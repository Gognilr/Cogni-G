# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# 预测引擎：XGBoost 推理 + OOD 检测 + 不确定性分解 + SHAP。
import os
import json
import math
import time
import traceback
import baselines as _baselines
from engines.common import ML_MODEL_DIR, _predict_model, _num_finite, _extract_feature_row
from engines.ood import _mspc_score
from engines.training import TrainingEngine
from engines.uncertainty import apply_trust_policy, evaluate_uncertainty

# ─────────────────────────────────────────────
# 预测引擎（优先使用 XGBoost，回退到公式）
# ─────────────────────────────────────────────
class PredictionEngine:
    def __init__(self, training_engine: TrainingEngine):
        self._training = training_engine

    def predict(self, context: dict) -> dict:
        # 优先尝试 XGBoost 模型
        ml_result = self._training.predict_with_model(context)
        # V6.1 M9：特征契约漂移被结构化阻断时，绝不回退公式预测——回退等于换一条路
        # 静默给出看似正常的结果，比直接失败更危险（TC61-NEG-032 的对齐纪律）。
        if ml_result is not None and ml_result.get('blocked'):
            return {
                'prediction_json': json.dumps(
                    {'predictions': [], 'source': 'blocked',
                     'error': ml_result.get('error'),
                     'feature_alignment': ml_result.get('feature_alignment'),
                     'hybrid_evidence': ml_result.get('hybrid_evidence'),
                     'blocked_note': '模型特征契约与运行时不一致，已阻断预测；请核对模型工件与平台版本'},
                    ensure_ascii=False),
                'shap_json': json.dumps([], ensure_ascii=False),
                'anomaly_flags_json': json.dumps([], ensure_ascii=False),
                'model_version': f'{self._training._model_type}-v2.0.0',
                'blocked': True,
                'blocked_code': ml_result.get('blocked_code'),
                'error': ml_result.get('error'),
                'feature_alignment': ml_result.get('feature_alignment'),
            }
        if ml_result is not None:
            return self._format_ml_prediction(ml_result, context)
        # 回退：公式预测（无训练模型）。审查 P2-01 修复：
        #   ① 不再输出编造的 SHAP top_features（旧 _compute_shap 的「设定值偏差/历史趋势/原料波动」
        #      是写死归因，会被前端当真实贡献展示）→ top_features 一律置空；
        #   ② confidence_score / trust_score / breakdown 一律输出 null（旧值 0.5/0.48 是写死数），
        #      让前端按 source='formula' 显示「无模型，结果仅供参考」，不伪装可信度。
        predictions = self._extract_predictions(context)
        shap_vals = [
            {
                'field_code': p.get('field_code'),
                'field_name': p.get('field_name'),
                'base_value': p.get('current_value'),
                'shap_value': None,
                'top_features': [],  # P2-01：无模型时不编造特征归因
            }
            for p in predictions
        ]
        return {
            'prediction_json': json.dumps({'predictions': predictions, 'source': 'formula',
                                           'ood_status': 'unknown', 'ood_score': None,
                                           'confidence_score': None,
                                           'trust_score': None,
                                           'trust_score_breakdown': None,
                                           'uncertainty_decision': 'ABSTAIN',
                                           'abstained': True,
                                           'supplement_evidence': ['完成模型训练并提供独立 OOF 校准证据'],
                                           'no_model_note': '当前工艺无训练模型，预测为公式估算，置信度不可用'},
                                          ensure_ascii=False),
            'shap_json': json.dumps(shap_vals, ensure_ascii=False),
            'anomaly_flags_json': json.dumps(self._detect_anomalies(context), ensure_ascii=False),
            'model_version': 'formula-v1.0.0',
            'ood_status': 'unknown',
            'ood_score': None,
            'confidence_score': None,
            'trust_score': None,
            'trust_score_breakdown': None,
            'uncertainty_decision': 'ABSTAIN',
            'abstained': True,
            'supplement_evidence': ['完成模型训练并提供独立 OOF 校准证据'],
        }

    def _format_ml_prediction(self, ml_result: dict, context: dict) -> dict:
        # ml_result 格式: {'predictions': {target: {...}}, 'ood_status': str, 'ood_score': float|None,
        #                  'aleatoric_uncertainty': float|None, 'epistemic_uncertainty': float|None}
        raw_predictions = ml_result.get('predictions', ml_result)  # 兼容旧格式
        ood_status = ml_result.get('ood_status', 'unknown')
        ood_score  = ml_result.get('ood_score', None)
        aleatoric_uncertainty = ml_result.get('aleatoric_uncertainty', None)  # G4
        epistemic_uncertainty = ml_result.get('epistemic_uncertainty', None)  # G4
        mspc = ml_result.get('mspc', None)  # G1: MSPC T²/SPE + 贡献图
        applicability_domain = ml_result.get('applicability_domain', None)  # L1: 三重应用域证据
        hierarchical_comparator = ml_result.get('hierarchical_comparator', None)  # B3h: 批次随机效应对照证据
        hierarchical_disagreement = bool(ml_result.get('hierarchical_disagreement', False))
        recommendation_status_hint = ml_result.get('recommendation_status_hint', 'UNCHANGED')
        baseline_dominant = bool(ml_result.get('baseline_dominant', False))  # P6-5
        feature_alignment = ml_result.get('feature_alignment', None)  # V6.1 M9：特征契约对齐证据
        uncertainty = ml_result.get('uncertainty')

        predictions = []
        for target, result in raw_predictions.items():
            if isinstance(result, dict):
                value   = result.get('value', 0)
                q10     = result.get('q10')
                q90     = result.get('q90')
                conf_lo = result.get('conf_lo')
                conf_hi = result.get('conf_hi')
                conf_method = result.get('conf_method')
                interval_calibration = result.get('interval_calibration')
                baseline_value = result.get('baseline_value')          # P6-5
                residual_correction = result.get('residual_correction')  # P6-5
            else:
                value = result
                q10 = q90 = conf_lo = conf_hi = conf_method = None
                interval_calibration = None
                baseline_value = residual_correction = None
            predictions.append({
                'field_code': target, 'field_name': self._training.CN_LABEL_NAMES.get(target, target),
                'predicted_value': value,
                'q10': q10, 'q90': q90,
                'conf_lo': conf_lo, 'conf_hi': conf_hi,
                'conf_method': conf_method,
                # V5.5 M2：页面/报告据此说明区间是否真有独立覆盖率证据。
                'interval_calibration': interval_calibration,
                'current_value': None, 'unit': '',
                # XGBoost 路径：预测目标是产品质量指标（训练时的 label_cols）
                'prediction_target_type': 'product_quality',
                # P6-5：灰箱分解（基线值 + 残差修正，无基线时 null）
                'baseline_value': baseline_value,
                'residual_correction': residual_correction,
            })
            if isinstance(result, dict) and result.get('hybrid_evidence') is not None:
                predictions[-1]['hybrid_evidence'] = result.get('hybrid_evidence')
        anomalies = self._detect_anomalies(context)
        # 单点标准化新颖度检测（非 PSI；PSI 需要两个样本窗口）
        standardized_novelty_info = self._compute_standardized_novelty(context)
        shap_values = self._compute_real_shap(context, list(raw_predictions.keys()))
        if not shap_values:
            shap_values = [
                {
                    'field_code': p['field_code'], 'field_name': p['field_name'],
                    'base_value': 0, 'shap_value': p['predicted_value'], 'top_features': [],
                }
                for p in predictions
            ]
        # GX-6：输入完整率——真实命中训练特征数/总特征数。中位数/0 填充的缺失特征在此如实计入。
        input_coverage = self._training.compute_input_coverage(context)
        if not isinstance(uncertainty, dict):
            # An older restored worker without H5 evidence is fail-closed.
            uncertainty = evaluate_uncertainty(
                raw_predictions,
                ood_status=ood_status,
                applicability_domain=applicability_domain,
                feature_alignment=feature_alignment,
                input_coverage=input_coverage,
                hierarchical_disagreement=hierarchical_disagreement,
                hierarchical_comparator=hierarchical_comparator,
                context=context,
            )
        decision = str(uncertainty.get('decision') or 'ABSTAIN').upper()
        if decision not in {'PREDICT', 'DEGRADED', 'CHECK_ONLY', 'ABSTAIN'}:
            decision = 'ABSTAIN'
            uncertainty = {
                **uncertainty,
                'decision': decision,
                'reason_codes': list(uncertainty.get('reason_codes') or []) + ['UQ_DECISION_INVALID'],
            }
        # P2-T2 综合可信度评分（3 维兼容）
        confidence_score = self._compute_confidence_score(ood_status, predictions, shap_values)
        # ADV-1: 5 维 TrustScore 几何平均
        trust_result = self._compute_trust_score_5d(
            ood_status, ood_score, predictions, shap_values, context
        )
        trust_result = apply_trust_policy(trust_result, uncertainty)
        confidence_cap = trust_result.get('confidence_cap')
        if isinstance(confidence_cap, (int, float)) and isinstance(confidence_score, (int, float)):
            confidence_score = round(min(confidence_score, float(confidence_cap)), 4)
        visible_predictions = predictions if decision in {'PREDICT', 'DEGRADED'} else []
        recommendation_status_hint = decision
        abstained = decision == 'ABSTAIN'
        return {
            'prediction_json': json.dumps(
                {'predictions': visible_predictions, 'source': 'xgboost',
                 'standardized_novelty_info': standardized_novelty_info,
                 'ood_status': ood_status, 'ood_score': ood_score,
                 'confidence_score': confidence_score,
                 'trust_score': trust_result['trust_score'],                  # ADV-1: 5 维综合
                 'trust_score_breakdown': trust_result['breakdown'],          # ADV-1: 各维度明细
                 'aleatoric_uncertainty': aleatoric_uncertainty,   # G4: 偶然不确定性
                 'epistemic_uncertainty': epistemic_uncertainty,   # G4: 认知不确定性
                 'mspc': mspc,   # G1: MSPC 多变量监控（T²/SPE + 贡献图）
                 'applicability_domain': applicability_domain,  # L1: SIMCA/杠杆/kNN，绝不含参考坐标
                 'hierarchical_comparator': hierarchical_comparator,
                 'hierarchical_disagreement': hierarchical_disagreement,
                 'recommendation_status_hint': recommendation_status_hint,
                 'uncertainty': uncertainty,
                 'uncertainty_decision': decision,
                 'abstain_reasons': uncertainty.get('reason_codes', []),
                 'supplement_evidence': uncertainty.get('supplement_evidence', []),
                 'abstained': abstained,
                 'input_coverage': input_coverage,   # GX-6: 输入完整率（缺失特征已中位数填充）
                 'baseline_dominant': baseline_dominant,   # P6-5: OOD 越界灰箱退化标注
                 'feature_alignment': feature_alignment},   # V6.1 M9：缺失窗特征显式降级证据
                ensure_ascii=False),
            'shap_json': json.dumps(shap_values, ensure_ascii=False),
            'anomaly_flags_json': json.dumps(anomalies, ensure_ascii=False),
            'model_version': f'{self._training._model_type}-v2.0.0',
            # OOD 检测结果也在顶层暴露，便于下游直接读取（无需解析 prediction_json）
            'input_coverage': input_coverage,   # GX-6: 顶层也暴露，便于下游免解析
            'ood_status': ood_status,
            'ood_score': ood_score,
            'confidence_score': confidence_score,
            'trust_score': trust_result['trust_score'],              # ADV-1 顶层
            'trust_score_breakdown': trust_result['breakdown'],      # ADV-1 顶层
            'aleatoric_uncertainty': aleatoric_uncertainty,  # G4: 偶然不确定性（顶层）
            'epistemic_uncertainty': epistemic_uncertainty,  # G4: 认知不确定性（顶层）
            'hierarchical_comparator': hierarchical_comparator,
            'hierarchical_disagreement': hierarchical_disagreement,
            'recommendation_status_hint': recommendation_status_hint,
            'applicability_domain': applicability_domain,
            'uncertainty': uncertainty,
            'uncertainty_decision': decision,
            'abstain_reasons': uncertainty.get('reason_codes', []),
            'supplement_evidence': uncertainty.get('supplement_evidence', []),
            'abstained': abstained,
            # V6.1 M9：顶层暴露契约对齐证据——degraded=True 时调用方不得宣称等价预测。
            'feature_alignment': feature_alignment,
        }

    def _compute_confidence_score(
        self,
        ood_status: str,
        predictions: list,
        shap_values: list,
    ) -> float:
        """
        P2-T2 综合可信度评分（0-1）

        公式：
          confidence = 0.40 × ood_component
                     + 0.40 × interval_component
                     + 0.20 × shap_component

        - ood_component:       in_dist=1.0 / near_boundary=0.6 / out_of_dist=0.2 / unknown=0.5
        - interval_component:  基于 (q90-q10)/|predicted| 相对区间宽度，越窄越高
        - shap_component:      Top-3 abs SHAP 占总量比例（集中度越高越可信）
        """
        # ── OOD 分量 ──
        ood_map = {'in_dist': 1.0, 'near_boundary': 0.6, 'out_of_dist': 0.2, 'unknown': 0.5}
        ood_component = ood_map.get(ood_status, 0.5)

        # ── 预测区间分量 ──
        rel_widths = []
        for p in predictions:
            q10 = p.get('q10')
            q90 = p.get('q90')
            pred = p.get('predicted_value') or p.get('value')
            if q10 is not None and q90 is not None and pred is not None and abs(pred) > 1e-6:
                width = abs(float(q90) - float(q10))
                rel_widths.append(width / abs(float(pred)))
        if rel_widths:
            avg_width = sum(rel_widths) / len(rel_widths)
            # 宽度 0 → score 1.0；宽度 2 (200%) → score 0.0；线性截断
            interval_component = max(0.0, 1.0 - avg_width / 2.0)
        else:
            interval_component = 0.5  # 无区间时中立

        # ── SHAP 集中度分量 ──
        try:
            all_abs = []
            for sv in shap_values:
                top_feats = sv.get('top_features', [])
                for tf in top_feats:
                    v = abs(float(tf.get('shap_value', 0) or 0))
                    all_abs.append(v)
            if all_abs:
                sorted_desc = sorted(all_abs, reverse=True)
                top3_sum = sum(sorted_desc[:3])
                total_sum = sum(all_abs)
                shap_component = top3_sum / total_sum if total_sum > 0 else 0.5
            else:
                shap_component = 0.5
        except Exception:
            shap_component = 0.5

        score = 0.40 * ood_component + 0.40 * interval_component + 0.20 * shap_component
        return round(max(0.0, min(1.0, score)), 4)

    # ── ADV-1: 5 维 TrustScore 几何平均 ───────────────────────────────────────

    def _compute_physics_align_score(
        self,
        predictions: list,
    ) -> float:
        """
        ADV-1 维度4: Training-domain Alignment Score（训练域一致性）

        计算预测目标值是否在训练集观测范围内（ ±σ 标准化距离）：
        - |z| ≤ 1: 1.0 — 训练域中心附近
        - 1 < |z| ≤ 2: 0.7 — 训练域边界附近
        - 2 < |z| ≤ 3: 0.4 — 接近或超过训练域
        - |z| > 3: 0.1 — 训练域外极值区域
        若无训练参考统计则返回 0.7（中立值）。
        """
        ref_stats = self._training._training_ref_stats
        target_cols = self._training._target_cols
        if not ref_stats or not target_cols or not predictions:
            return 0.7

        scores = []
        for p in predictions:
            fc = p.get('field_code', '')
            val = p.get('predicted_value')
            if val is None:
                continue
            # 优先精确匹配，其次遍历目标列
            ref = ref_stats.get(fc)
            if ref is None:
                # 尝试在 target_cols 中匹配（target 可能与 field_code 不一致）
                for tc in target_cols:
                    if tc in ref_stats:
                        ref = ref_stats[tc]
                        break
            if ref is None:
                continue
            mean = ref.get('mean', 0)
            std  = ref.get('std', 0)
            if std < 1e-8:
                continue
            z = abs(float(val) - float(mean)) / float(std)
            if z <= 1.0:
                scores.append(1.0)
            elif z <= 2.0:
                scores.append(0.7)
            elif z <= 3.0:
                scores.append(0.4)
            else:
                scores.append(0.1)

        return round(sum(scores) / len(scores), 4) if scores else 0.7

    def _compute_feedback_accumulation_score(
        self,
        ood_status: str,
        ood_score,
    ) -> float:
        """
        ADV-1 维度5: Sample Support Score（样本支持度）

        使用 OOD 检测分数和样本量代理估计当前工况的样本支持度：
        - OOD score 越高（越靠近训练分布核心），说明该区域样本密集
        - 绝对样本量补偿：小样本即使 in_dist 也降分

        映射规则：
          ood_score  ≥ -0.1 且样本量 ≥ 50 : 0.9
          ood_score  ≥ -0.1 且样本量 < 50  : 0.6
          ood_score in [-0.3, -0.1]        : 0.6
          ood_score  < -0.3                 : 0.3
          无 OOD 检测器时：按样本量映射
        """
        # V6.8 H10：按版本预测时取训练当时的数据池规模（可复现）；其余仍是当前数据池规模。
        sample_count = self._training.support_sample_count()

        if ood_score is not None:
            score_val = float(ood_score)
            if score_val >= -0.1:
                base = 0.9 if sample_count >= 50 else 0.6
            elif score_val >= -0.3:
                base = 0.6
            else:
                base = 0.3
        else:
            # 无 OOD 检测器时按样本量代理
            if sample_count >= 200:
                base = 0.8
            elif sample_count >= 50:
                base = 0.6
            else:
                base = 0.3
        return round(base, 4)

    def _compute_trust_score_5d(
        self,
        ood_status: str,
        ood_score,
        predictions: list,
        shap_values: list,
        context: dict,
    ) -> dict:
        """
        ADV-1: 5 维 TrustScore 加权几何平均

        5 个维度（各 0-1）：
          D1 OOD 适配度        (w=0.25)
          D2 预测区间收紧度     (w=0.25)
          D3 SHAP 集中度        (w=0.20)
          D4 训练域一致性        (w=0.15)
          D5 样本支持度          (w=0.15)

        加权几何平均：
          log(T) = Σ wᵢ × log(max(0.01, Dᵢ))
          T = exp(log(T))

        返回 {trust_score: float, breakdown: {d1,d2,d3,d4,d5}}
        """
        import math

        # D1: OOD 适配度
        ood_map = {'in_dist': 1.0, 'near_boundary': 0.6, 'out_of_dist': 0.2, 'unknown': 0.5}
        d1 = ood_map.get(ood_status, 0.5)

        # D2: 预测区间收紧度（与 _compute_confidence_score 保持一致）
        rel_widths = []
        for p in predictions:
            q10 = p.get('q10')
            q90 = p.get('q90')
            pred = p.get('predicted_value') or p.get('value')
            if q10 is not None and q90 is not None and pred is not None and abs(float(pred)) > 1e-6:
                width = abs(float(q90) - float(q10))
                rel_widths.append(width / abs(float(pred)))
        d2 = max(0.0, 1.0 - sum(rel_widths) / len(rel_widths) / 2.0) if rel_widths else 0.5

        # D3: SHAP 集中度。定义固定为全量绝对贡献中的 Top-3 占比：
        #   sum(top3_abs_shap) / sum(all_abs_shap)
        # 旧实现误写为最大单项/总量×3，既不是 Top-3，也会在均匀贡献时虚高。
        # _compute_real_shap 会提供 abs_shap_total；旧持久化/兼容载荷缺失该字段时
        # 仅以已提供 top_features 作保守近似，绝不把缺失贡献当成零后再抬高分数。
        try:
            all_abs = []
            total_abs = 0.0
            for sv in shap_values:
                observed_abs = []
                for tf in sv.get('top_features', []):
                    value = tf.get('contribution', tf.get('shap_value', 0))
                    observed_abs.append(abs(float(value or 0)))
                all_abs.extend(observed_abs)
                declared_total = sv.get('abs_shap_total')
                if declared_total is not None and float(declared_total) > 0:
                    total_abs += abs(float(declared_total))
                else:
                    total_abs += sum(observed_abs)
            if all_abs and total_abs > 0:
                d3 = min(1.0, sum(sorted(all_abs, reverse=True)[:3]) / total_abs)
            else:
                d3 = 0.5
        except Exception:
            d3 = 0.5

        # D4: 训练域一致性。当前实现仅比较预测值与训练分布，
        # 尚未接入守恒、工业极限或表达式规则，不能称为物理一致性。
        d4 = self._compute_physics_align_score(predictions)

        # D5: 样本支持度。当前实现使用 OOD 与总样本量代理，
        # 尚未按相邻工况的闭环反馈密度计算。
        d5 = self._compute_feedback_accumulation_score(ood_status, ood_score)

        # 加权几何平均
        weights = [0.25, 0.25, 0.20, 0.15, 0.15]
        dims    = [d1, d2, d3, d4, d5]
        log_sum = sum(w * math.log(max(0.01, d)) for w, d in zip(weights, dims))
        trust   = round(max(0.0, min(1.0, math.exp(log_sum))), 4)

        return {
            'trust_score': trust,
            'breakdown': {
                'd1_ood': round(d1, 4),
                'd2_interval': round(d2, 4),
                'd3_shap': round(d3, 4),
                'd4_training_domain': round(d4, 4),
                'd5_sample_support': round(d5, 4),
            }
        }

    def _compute_standardized_novelty(self, context: dict) -> dict:
        """计算单点相对训练分布的标准化新颖度，而非 PSI。

        PSI 需要基准窗口和当前窗口的分箱频率，单个预测点不具备该
        样本基础。因此这里明确输出 standardized_novelty_info；保留方法
        名仅避免扩大内部调用改动范围。
        """
        te = self._training
        if not te._training_ref_stats or not te._feature_cols:
            return {}
        try:
            row = _extract_feature_row(context)

            high_drift = []
            novelty_scores = {}
            for col in te._feature_cols:
                ref = te._training_ref_stats.get(col)
                val = row.get(col)
                if ref is None or val is None:
                    continue
                std = max(ref.get('std', 1.0), 1e-6)
                z = abs(float(val) - ref.get('mean', 0.0)) / std
                novelty_scores[col] = round(float(z), 3)
                if z > 2.5:
                    high_drift.append(col)

            if not novelty_scores:
                return {}
            max_z = max(novelty_scores.values())
            return {
                'metric': 'standardized_novelty',
                'interpretation': 'single_point_relative_to_training_distribution',
                'overall_novelty': 'high' if max_z > 3 else ('medium' if max_z > 2 else 'low'),
                'high_novelty_features': high_drift,
                'max_standardized_distance': round(max_z, 3),
            }
        except Exception:
            return {}

    def _compute_real_shap(self, context: dict, target_order: list) -> list:
        """使用 shap.TreeExplainer 计算真实特征贡献（支持 XGBoost/RF/LGB），失败时返回空列表"""
        try:
            import shap as shap_lib
            te = self._training
            np = te._ml_modules.get('np')
            xgb = te._ml_modules.get('xgb')   # P6-6：链式前向预测需用（_predict_model）
            if not np or not te._models or not te._scaler or not te._feature_cols:
                return []
            features = te._extract_features_from_context(context)
            if features is None:
                return []
            X_scaled = te._scaler.transform(np.array([features]))
            X_scaled = te._append_cluster_feature(X_scaled)
            # P6-7：GPR 不支持 TreeSHAP，使用 permutation importance 替代
            if te._model_type == 'gaussian_process':
                result = []
                gp_fi = getattr(te, '_gp_feature_importances', {})
                for target in target_order:
                    fi = gp_fi.get(target)
                    if not fi:
                        result.append({
                            'field_code': target, 'field_name': target,
                            'base_value': 0.0, 'shap_value': 0.0,
                            'abs_shap_total': 0.0,
                            'top_features': [],
                            'note': 'GPR 不支持 TreeSHAP，特征重要性使用 permutation importance',
                        })
                        continue
                    means = fi.get('importances_mean', [])
                    fcols = fi.get('feature_cols', [])
                    indexed = sorted(enumerate(means), key=lambda x: abs(x[1]), reverse=True)
                    top_features = []
                    for idx, imp in indexed[:5]:
                        if idx < len(fcols):
                            top_features.append({'feature': fcols[idx], 'contribution': round(float(imp), 4)})
                    result.append({
                        'field_code': target, 'field_name': target,
                        'base_value': 0.0,
                        'shap_value': round(float(sum(abs(m) for m in means)), 4),
                        'abs_shap_total': round(float(sum(abs(m) for m in means)), 4),
                        'top_features': top_features,
                        'note': 'permutation importance（GPR，口径与 SHAP 不同）',
                    })
                return result
            # P6-6：链式多目标——booster 训练时含前序链特征列，SHAP 输入须按链序逐目标补齐
            # 这些列（与 _cluster_id 同理）落在 te._feature_cols 之外，下方 idx<len(feature_cols)
            # 守卫自然将其排除出 Top 展示，但仍计入 np.sum(sv_row) 总量（预测=base+Σshap 不变量保持）。
            _shap_chain_xin = {}
            if getattr(te, '_chained_enabled', False) and getattr(te, '_chain_order', None):
                _sx_feat_dict = {te._feature_cols[k]: features[k] for k in range(len(te._feature_cols))}
                _sx_vals = {}
                for _st in te._chain_order:
                    if _st not in te._models:
                        continue
                    _scc = te._chain_cols_for.get(_st, [])
                    if _scc:
                        _sx_extra = np.array([[_sx_vals.get(_e, 0.0) for _e in _scc]], dtype=np.float32)
                        _sx_in = np.hstack([np.asarray(X_scaled, dtype=np.float32), _sx_extra])
                    else:
                        _sx_in = X_scaled
                    _shap_chain_xin[_st] = _sx_in
                    try:
                        _sx_resid = float(_predict_model(te._models[_st], _sx_in, te._model_type, xgb)[0])
                        _sx_bl = te._baselines.get(_st)
                        _sx_bval = float(_baselines.eval_baseline_row(_sx_bl, _sx_feat_dict)) if _sx_bl else 0.0
                        _sx_vals[_st] = _sx_bval + _sx_resid
                    except Exception:
                        _sx_vals[_st] = 0.0
            result = []
            for target in target_order:
                booster = te._models.get(target)
                if booster is None:
                    continue
                _shap_x = _shap_chain_xin.get(target, X_scaled)
                explainer = shap_lib.TreeExplainer(booster)
                sv = explainer.shap_values(_shap_x)   # shape (1, n_features)
                sv_row = sv[0] if hasattr(sv[0], '__len__') else sv
                indexed = sorted(enumerate(sv_row), key=lambda x: abs(x[1]), reverse=True)
                top_features = []
                for idx, contrib in indexed[:5]:
                    if idx < len(te._feature_cols):
                        top_features.append({
                            'feature': te._feature_cols[idx],
                            'contribution': round(float(contrib), 4),
                        })
                base_val = explainer.expected_value
                if hasattr(base_val, '__len__'):
                    base_val = float(base_val[0])
                else:
                    base_val = float(base_val)
                result.append({
                    'field_code': target,
                    'field_name': target,
                    'base_value': round(base_val, 4),
                    'shap_value': round(float(np.sum(sv_row)), 4),
                    'abs_shap_total': round(float(np.sum(np.abs(sv_row))), 4),
                    'top_features': top_features,
                })
            return result
        except Exception as e:
            print(f'[SHAP] TreeExplainer 计算失败，将使用占位数据: {e}')
            return []

    def _extract_predictions(self, context: dict) -> list:
        results = []
        layer3 = context.get('layer3_process_dynamic', [])
        for area in layer3:
            for stage in area.get('stages', []):
                for unit in stage.get('units', []):
                    for metric in unit.get('metrics', []):
                        if not metric.get('is_external_send'):
                            continue
                        actual = metric.get('actual_value')
                        setpoint = metric.get('setpoint_value')
                        if isinstance(actual, (int, float)) and isinstance(setpoint, (int, float)):
                            predicted = actual + (setpoint - actual) * 0.3
                            cpk = metric.get('cpk')
                            if cpk and isinstance(cpk, (int, float)):
                                predicted += (1.33 - cpk) * 0.1
                            results.append({
                                'field_code': metric.get('field_code'),
                                'field_name': metric.get('field_name'),
                                'current_value': actual,
                                'predicted_value': round(predicted, 4),
                                'unit': metric.get('unit'),
                                # 公式回退路径：预测目标是工艺参数（向设定值趋近的估算）
                                # 与 XGBoost 路径的产品质量目标（product_quality）语义不同，
                                # 下游消费方应据此字段区别显示。
                                'prediction_target_type': 'process_parameter',
                            })
        return results

    def _compute_shap(self, predictions: list, context: dict) -> list:
        shap_values = []
        for pred in predictions:
            shap_values.append({
                'field_code': pred.get('field_code'),
                'field_name': pred.get('field_name'),
                'base_value': round(pred.get('current_value', 0), 2),
                'shap_value': round(pred.get('predicted_value', 0) - pred.get('current_value', 0), 4),
                'top_features': [
                    {'feature': '设定值偏差', 'contribution': round((pred.get('predicted_value', 0) - pred.get('current_value', 0)) * 0.5, 4)},
                    {'feature': '历史趋势', 'contribution': round((pred.get('predicted_value', 0) - pred.get('current_value', 0)) * 0.3, 4)},
                    {'feature': '原料波动', 'contribution': round((pred.get('predicted_value', 0) - pred.get('current_value', 0)) * 0.2, 4)},
                ],
            })
        return shap_values

    def _detect_anomalies(self, context: dict) -> list:
        anomalies = []
        layer3 = context.get('layer3_process_dynamic', [])
        for area in layer3:
            for stage in area.get('stages', []):
                for unit in stage.get('units', []):
                    for metric in unit.get('metrics', []):
                        actual = metric.get('actual_value')
                        setpoint = metric.get('setpoint_value')
                        if isinstance(actual, (int, float)) and isinstance(setpoint, (int, float)):
                            deviation = abs(actual - setpoint) / (abs(setpoint) + 1e-6)
                            if deviation > 0.15:
                                anomalies.append({
                                    'field_code': metric.get('field_code'),
                                    'field_name': metric.get('field_name'),
                                    'actual_value': actual,
                                    'setpoint_value': setpoint,
                                    'deviation_ratio': round(deviation, 4),
                                    'severity': 'high' if deviation > 0.3 else 'medium',
                                })
        return anomalies


# 审查 P3-01：SimilarityEngine（/similar，hash 编造相似度）与 AnomalyEngine（/anomaly，
#   写死阈值 ±10 / z=actual/3）为假数据端点，渲染层无任何调用（相似案例用真实 CBR
#   findSimilarArchived；异常用 OOD/MSPC），已整体删除以杜绝假数据回流。真实相似工况
#   检索见 /similar_episodes（MASS FFT）。

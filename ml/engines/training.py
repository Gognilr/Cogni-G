# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# 训练引擎：数据管理/训练/漂移/版本/黄金批次等。
import os
import json
import math
import time
import threading
import traceback
import baselines as _baselines
from engines.common import (ML_MODEL_DIR, _now_iso, _try_import_ml, _predict_model, _num_finite,
    _compute_derivative_features, _spearman_rho, _select_pls_components,
    _search_xgb_hyperparams, _extract_feature_row)
from engines.safe_artifact_loader import (safe_joblib_load, verify_ml_artifacts, write_trust_manifest,
    atomic_write_json, MlArtifactIntegrityError, integrity_cause, VERSIONS_DIR_NAME,
    _is_reparse_point)
from engines.chain_evidence import ScopedChain, EvidenceUnavailable
from engines.fold_pipeline import prepare as prepare_fold, stable_centers, encode_centers
from engines.training_contract import MODEL_CONTRACT, valid_process, valid_revision, run_config, observed_stats, admit_observations, feature_gain_weights, observed_coverage
import re
import shutil
import tempfile
from pathlib import Path
from engines.ood import _mspc_fit, _mspc_score
from engines.window_feature_schema import (
    SCHEMA_VERSION as _WF_SCHEMA_VERSION, SCHEMA_HASH as _WF_SCHEMA_HASH,
    is_enabled_window_stat_feature_key as _wf_is_enabled_window_stat_key,
    is_report_degraded_feature_key as _wf_is_report_degraded_key)
from engines.applicability_domain import fit_applicability_domain, score_applicability_domain
from engines.drift import detect_error_drift
from engines.conformal import (
    build_mondrian_calibration, build_time_window_coverage_report, select_margin,
)
from engines.model_card_evidence import build_evidence as build_model_card_evidence
from engines.hierarchical_batch import fit_batch_comparator, compare_prediction as compare_batch_prediction
from engines.uncertainty import (
    build_adaptive_calibration, calibrate_interval, evaluate_uncertainty,
)

# 回退用：OOD 分数缺失时按状态映射认知不确定性。
_EPISTEMIC_BY_OOD_STATUS = {'in_dist': 0.1, 'near_boundary': 0.5, 'out_of_dist': 0.9, 'unknown': 0.5}

# V6.8 H10：版本目录名 = training_run_id，来自 HTTP 请求体，必须是**单段安全目录名**
# （不含路径分隔符 / 冒号 / 空白；首尾不得是点——Windows 会悄悄剥掉结尾的点，使 `x.` 与 `x` 撞名）。
_VERSION_ID_RE = re.compile(r'^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$')


class ModelVersionUnavailable(RuntimeError):
    """V6.8 H10：请求的模型版本不存在 / 工件不全 / 信任校验失败 / 身份对不上。

    调用方（server.py）据此回 409 + 结构化 code；**绝不回退到别的版本静默预测**。
    code: VERSION_ID_INVALID | VERSION_NOT_FOUND | VERSION_ARTIFACTS_INCOMPLETE |
          VERSION_INTEGRITY_FAILED | VERSION_RUN_ID_MISMATCH | VERSION_LOAD_FAILED
    """

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


# R54：XGBoost 提升轮数的**单一口径**。CV 折、超参搜索与最终全量模型
# 必须用同一个值、同一种停止方式，否则公布的指标描述的不是上线的那个估计器。
# （原本还有一条 holdout 回退路径，R56 实测不可达且不应接入，已退役删除。）
#
# R55 起 `XGB_BOOST_ROUNDS` 的角色收窄为**轮数上限**：固定 200 轮在低信噪比语料上
# 过拟合（实测五折 21–49 棵树的模型每折 MAE 都更低、固定 200 轮 R² 为负）。
# 代表轮数改由「每折早停取 best_iteration → 中位数」选出（见 `_select_boost_rounds`），
# **折内与最终全量模型都用这个代表轮数、都不早停**——只给 CV 早停而最终模型仍固定
# 200 轮，就是 R54 已定案的"估计器不同一"换个位置重犯。
XGB_BOOST_ROUNDS = 200
# R55：轮数选择探针的早停耐心。探针**只用于选轮数**，其 booster 不产出任何
# 指标、OOF、区间或上线工件。
XGB_EARLY_STOPPING_ROUNDS = 20
# R55：代表轮数下限。早停在极噪语料上可能只建两三棵树，那已不是"正则化"而是
# 退化成近似常数模型；下限之外的选择如实上报（`clamped`），不静默改写。
XGB_MIN_BOOST_ROUNDS = 10


def _select_boost_rounds(np, xgb, params, X, y, weight_of, cv_splits, target='', prepared=None):
    """R55：用 CV 折早停选一个**代表轮数**，返回 `(rounds, info)`。

    形状（负责人 2026-09-08 裁定的方向 C）：每折在自己的验证折上早停，取
    `best_iteration + 1` 作该折的最优树数，五折取**中位数**当代表轮数；随后
    折内评估与最终全量模型**都用这个轮数、都不早停**，估计器身份因此仍然同一。

    三个必须写死在这里的性质：

    1. **探针的 booster 只用来读轮数**，绝不返回、不产指标、不进 OOF、不进上线工件。
       泄漏面因此只有"轮数这一个标量由折内验证信息选出"这一点。
    2. 由此**公布的 CV 指标对该标量轻微乐观**，如实写进
       `metrics[target]['boost_rounds'].metric_optimism`，不靠读代码推断
       （成例：R51 的 `sample_weighting.metric_weighted`）。
    3. 探针失败（xgboost 版本无 `best_iteration`、折不可用、训练抛错）时
       **回退到上限并如实声明 `status:'fallback'` + 原因**，不静默假装选过。

    明确否决的三条替代（见 V6.6 R55）：嵌套 CV（成本 ×折数²）、独立保留集早停
    （160 条切 15% 仅 24 条且白扔数据）、只加正则化不早停（调参本身仍需验证）。
    """
    info = {
        'source': 'cv_fold_early_stopping_median',
        'aggregate': 'median',
        'max_rounds': XGB_BOOST_ROUNDS,
        'min_rounds': XGB_MIN_BOOST_ROUNDS,
        'early_stopping_rounds': XGB_EARLY_STOPPING_ROUNDS,
        'applies_to': 'cv_folds+final_full_model',
        'quantile_models_rounds': XGB_BOOST_ROUNDS,
        'quantile_models_note': ('代表轮数由平方误差目标的早停选出，不移植到分位数目标；'
                                 'q10/q90 的折外与全量两侧同用上限轮数，两侧同口径，'
                                 '不产生证据/模型错配'),
        'metric_optimism': 'ROUNDS_SELECTED_ON_CV_FOLDS',
        'metric_optimism_note': ('代表轮数用了折内验证信息，公布的 CV 指标对这一个标量'
                                 '轻微乐观；折与全量仍是同一估计器，指标描述的就是上线的那个模型'),
    }
    if not cv_splits:
        info.update({'status': 'fallback', 'selected': XGB_BOOST_ROUNDS,
                     'fold_best_iterations': [], 'reason': 'NO_CV_SPLITS'})
        return XGB_BOOST_ROUNDS, info
    best_iters = []
    try:
        for fold_id,(tr_idx, vl_idx) in enumerate(cv_splits):
            if len(tr_idx) < 2 or len(vl_idx) < 2:
                continue
            fold=prepared[fold_id] if prepared is not None else None
            _dtr = xgb.DMatrix(fold.train_x if fold else X[tr_idx],label=fold.train_y if fold else y[tr_idx],weight=weight_of(tr_idx))
            _dvl = xgb.DMatrix(fold.valid_x if fold else X[vl_idx],label=fold.valid_y if fold else y[vl_idx])
            _probe = xgb.train(params, _dtr, num_boost_round=XGB_BOOST_ROUNDS,
                               evals=[(_dtr, 'tr'), (_dvl, 'vl')],
                               early_stopping_rounds=XGB_EARLY_STOPPING_ROUNDS,
                               verbose_eval=False)
            _bi = getattr(_probe, 'best_iteration', None)
            # best_iteration 是 0 基下标，树数 = 下标 + 1。取不到时退回实际建树数。
            best_iters.append(int(_bi) + 1 if _bi is not None else int(_probe.num_boosted_rounds()))
    except Exception as _pe:                                    # noqa: BLE001
        info.update({'status': 'fallback', 'selected': XGB_BOOST_ROUNDS,
                     'fold_best_iterations': [int(v) for v in best_iters],
                     'reason': f'PROBE_FAILED: {_pe}'})
        return XGB_BOOST_ROUNDS, info
    if not best_iters:
        info.update({'status': 'fallback', 'selected': XGB_BOOST_ROUNDS,
                     'fold_best_iterations': [], 'reason': 'NO_USABLE_FOLD'})
        return XGB_BOOST_ROUNDS, info
    raw = int(round(float(np.median(np.asarray(best_iters, dtype=float)))))
    selected = max(XGB_MIN_BOOST_ROUNDS, min(XGB_BOOST_ROUNDS, raw))
    info.update({'status': 'selected', 'selected': selected,
                 'median_raw': raw, 'clamped': bool(selected != raw),
                 'fold_best_iterations': [int(v) for v in best_iters]})
    if target:
        print(f'[ML] R55 轮数选择[{target}]：折内早停 {best_iters} → 代表轮数 {selected}'
              f'（上限 {XGB_BOOST_ROUNDS}，折与全量同用此轮数且都不早停）')
    return selected, info


# 时间衰减半衰期（天）：180 天前的样本采纳权重减半，360 天前减为 0.25。
TIME_DECAY_HALF_LIFE_DAYS = 180.0
_TIME_DECAY_K = math.log(2.0) / TIME_DECAY_HALF_LIFE_DAYS


def _parse_recorded_at(value):
    """解析 `_recorded_at`；无法解析时返回 None（调用方按"未知即最新"处理）。"""
    if not value:
        return None
    from datetime import datetime, timezone
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def compute_time_decay_factors(recorded_at_values):
    """R47：按"池内最新样本"为基准计算时间衰减因子，**全程不读墙上时钟**。

    原实现以 `datetime.now()` 为基准：`decay = exp(-λ·(now - recorded))`，再
    `round(w, 6)`。于是同一份**未变化**的数据池每隔约 26 秒重训就会得到一组不同的
    `_sample_weight`（一个量化步），进而得到一个不同的模型。实测（V6.6 R47 归因）：
    同进程连训四轮，权重 0.865991 → 0.865990 → 0.865988 → 0.865987，主模型与
    q10/q90 分位数模型的 `save_raw` 哈希每轮都变，而**未加权**的 CV/OOF 工件
    （train_metrics、calibration_residuals、cqr_calibration、feature_medians）
    逐位不变——加权入口是唯一变量。

    衰减的业务语义只由样本之间的**相对新旧**决定：
        exp(-λ·d_i) / exp(-λ·d_j) = exp(-λ·(d_i - d_j))
    基准时刻只给所有权重乘一个公共常数。该常数对加权最小二乘是恒等变换，**但**
    XGBoost 的 `reg_lambda` 与 `min_child_weight` 是绝对量（叶值 = -G/(H+λ)），
    公共缩放会真实改变叶值与分裂门槛。也就是说：这个尺度既没有业务含义、又足以
    让模型不可复现。改为以池内最新样本为基准后，**样本间相对权重逐位不变**，绝对
    尺度不再随"什么时候按下训练"漂移。

    未知/不可解析的时间戳按"最新"处理（因子 1.0），与原实现一致——原实现下这类
    样本的 `now - now = 0`，同样得 1.0。
    """
    return [1.0 if age is None else math.exp(-_TIME_DECAY_K * age)
            for age in compute_sample_age_days(recorded_at_values)]


def compute_sample_age_days(recorded_at_values):
    """R53：每条样本相对**池内最新样本**的天数；不可解析时返回 None。

    基准与 `compute_time_decay_factors` 是同一个（池内最新样本，**不读墙上时钟**），
    两者共用本函数，避免出现两个会各自漂移的时间基准——R47 的确定性结论正是建立在
    "基准不随什么时候按下训练而变"上的。

    ⚠ 与衰减的一处**故意不同**：衰减把时间未知的样本按"最新"处理（因子 1.0，不惩罚，
    向后兼容旧样本）；而分窗报告**不能**这么干——把时间未知的样本算进"最近三个月"
    就是伪造近期证据。这里返回 None，由调用方归入显式的未知窗并如实声明。
    """
    parsed = [_parse_recorded_at(value) for value in recorded_at_values]
    known = [item for item in parsed if item is not None]
    if not known:
        return [None] * len(parsed)
    newest = max(known)
    return [None if item is None else max(0.0, (newest - item).total_seconds() / 86400.0)
            for item in parsed]


# R53：分层报告用的时间窗。**互斥**（每条样本恰好落一个窗），因为 Mondrian conformal
# 要求分组是校准集的一个**划分**：窗口一旦嵌套（"最近 3 个月" ⊂ "最近 6 个月"），
# 同一个校准点会被多个组重复使用，组内的有限样本覆盖论证就不再成立——那正是本条
# 被明令禁止的"覆盖率保证退化"。嵌套的累计窗只用于**描述性评分**（MAE/R²），不涉及
# 覆盖保证，见 `windowed_score_windows`。
TIME_WINDOW_EDGES_DAYS = (91.0, 182.0, 365.0)
TIME_WINDOW_UNKNOWN = 'AGE_UNKNOWN'


def time_window_group(age_days):
    """把样本年龄映射到互斥时间窗；年龄未知返回显式未知窗，不冒充近期。"""
    if age_days is None:
        return TIME_WINDOW_UNKNOWN
    try:
        age = float(age_days)
    except (TypeError, ValueError):
        return TIME_WINDOW_UNKNOWN
    if not math.isfinite(age):
        return TIME_WINDOW_UNKNOWN
    if age < TIME_WINDOW_EDGES_DAYS[0]:
        return 'W0_3M'
    if age < TIME_WINDOW_EDGES_DAYS[1]:
        return 'W3_6M'
    if age < TIME_WINDOW_EDGES_DAYS[2]:
        return 'W6_12M'
    return 'W12M_PLUS'


def decompose_uncertainty(np, results: dict, ood_score, ood_status):
    """G4：把不确定性分解为偶然（aleatoric）与认知（epistemic）两部分。

    aleatoric = 数据自身不可消除的噪声，用分位数区间的相对宽度估计；
    epistemic = 模型知识缺口，用 OOD 偏离程度估计。

    **两者都必须落在 [0, 1]**——它们是方差量纲的归一化量，负值无物理意义。
    此前 aleatoric 只夹了上界（`min(1.0, …)`）而 epistemic 两端都夹，不对称即漏写：
    分位数交叉（q90 < q10）时裸差值 `q90 - q10` 为负，实测产出过 `-0.0027`。

    分位数交叉是分位数回归的已知病态，本模块的 conformal 路径早已用 `min()`/`max()`
    兜住（见 conf_lo/conf_hi 的计算）；这里取 `abs()` 与那处同口径——区间"宽度"是
    |q90 - q10|，与两端谁大谁小无关。交叉事实本身通过告警暴露，不静默吞掉。

    从 TrainingEngine 提取为模块级函数，是为了让它能被直接调用测试——内联在大方法里
    时无法构造交叉输入去验证边界。
    """
    aleatoric_uncertainty = None
    widths = []
    crossed = []
    for target, t_data in (results or {}).items():
        q10v, q90v, val = t_data.get('q10'), t_data.get('q90'), t_data.get('value', 0.0)
        if q10v is None or q90v is None:
            continue
        scale = max(abs(val), 1e-6)
        if q90v < q10v:
            crossed.append(target)
        widths.append(abs(q90v - q10v) / scale)
    if crossed:
        print(f'[ML Uncertainty] 分位数交叉（q90 < q10）: {crossed}；'
              f'已按 |q90-q10| 取宽度，请复核分位数模型或 conformal 校准')
    if widths:
        # 相对区间宽度映射到 [0,1]：宽度 >= 0.5 视为高偶然不确定性。
        # `max(0.0, …)` 是纵深防御，与下方 epistemic 同口径。**实测它当前不可达**
        # （abs() 已保证每个 width >= 0，故均值必非负）——留着是为了日后有人改动宽度
        # 算法时不至于静默重新引入负值；TC65-R45 已如实标注"本门无法证明它必要"。
        aleatoric_uncertainty = round(min(1.0, max(0.0, float(np.mean(widths)) / 0.5)), 4)

    if ood_score is not None:
        # OOD score 范围约 [-0.7, 0]；分数越小认知不确定性越高（0 → 0，-0.5 → 1）。
        epistemic_uncertainty = round(min(1.0, max(0.0, -ood_score / 0.5)), 4)
    else:
        epistemic_uncertainty = _EPISTEMIC_BY_OOD_STATUS.get(ood_status, 0.5)

    return aleatoric_uncertainty, epistemic_uncertainty


# ─────────────────────────────────────────────
# 训练引擎
# ─────────────────────────────────────────────
class TrainingEngine:
    """XGBoost 多目标回归训练引擎，支持从 JSON 样本或 Excel 文件训练"""

    # 训练状态
    STATUS_IDLE = 'idle'
    STATUS_TRAINING = 'training'
    STATUS_DONE = 'done'
    STATUS_FAILED = 'failed'

    # #18/#25 P2：每个 TrainingEngine 实例的持久化路径在 __init__ 中按工艺子目录
    # （models/<process_code>/）设置为实例属性（self.DATA_POOL_FILE 等）。以下 LEGACY_*
    # 类常量是旧版"扁平"路径（models/ 根目录下，工艺隔离前的单池单模型），仅用于
    # __init__ 中把存量文件一次性迁入 needle_coke 子目录（_migrate_legacy_flat_files）。
    LEGACY_DATA_POOL_FILE = os.path.join(ML_MODEL_DIR, 'data_pool.json')
    LEGACY_VERSION_SNAPSHOTS_DIR = os.path.join(ML_MODEL_DIR, 'version_snapshots')
    LEGACY_MODEL_FILE_PREFIX = os.path.join(ML_MODEL_DIR, 'xgb_model_')
    LEGACY_SCALER_FILE = os.path.join(ML_MODEL_DIR, 'feature_scaler.pkl')
    LEGACY_META_FILE = os.path.join(ML_MODEL_DIR, 'model_meta.json')
    LEGACY_OOD_DETECTOR_FILE = os.path.join(ML_MODEL_DIR, 'ood_detector.pkl')
    LEGACY_CLUSTER_DIR = os.path.join(ML_MODEL_DIR, 'clusters')

    # 工艺隔离前的默认工艺（存量单池单模型归属此工艺）
    DEFAULT_PROCESS_CODE = 'needle_coke'

    # ADV-4: K-Means 分群最小样本量门控
    KMEANS_MIN_SAMPLES = 300

    # ⚠ G0 行业包平台化（2026-06-12）：以下两个列表【仅】用于旧版"固定 Excel 模板"
    # 导入路径（train_from_excel / _load_excel，针状焦专属模板，按列位置重命名）。
    # 平台主路径（数据池 / 历史归档训练）【不再】把它们当作"未配置 Schema 时的默认列"——
    # 见 _train_worker 第 2 节：无 schema 的数据池/归档训练已改为阻断报错，不静默猜测列，
    # 避免在其它装置（非针状焦）上误用针状焦字段。请通过 /set_schema 配置特征/标签列。
    # Excel 固定模板期望的特征列（原料 + 工艺参数）
    EXCEL_FEATURE_COLS = [
        'density_20', 'sulfur_content', 'nitrogen_content', 'acid_value',
        'flash_point', 'viscosity_50', 'distillation_ibp', 'distillation_50pct',
        'distillation_ep', 'metal_ni', 'metal_v', 'carbon_residue', 'wax_content',
    ]
    # Excel 固定模板期望的标签列（成品质量）
    EXCEL_LABEL_COLS = [
        'true_density', 'sulfur_content_product', 'CTE_value',
        'microstrength', 'ash_content', 'volatile_matter',
    ]
    # #9：特征/标签列 code → 中文名的单一映射（预测 field_name 与 Excel 导出共用）。
    # 预测路径（XGBoost）此前把 field_name 直接设成英文 label code（如 CTE_value），
    # 致前端反馈弹窗/SHAP 目标列显示英文代号难分辨；此处统一供 field_name 解析（缺失回退 code）。
    CN_LABEL_NAMES = {
        'density_20': '20℃密度', 'sulfur_content': '硫含量', 'nitrogen_content': '氮含量',
        'acid_value': '酸值', 'flash_point': '闪点', 'viscosity_50': '50℃黏度',
        'distillation_ibp': '初馏点', 'distillation_50pct': '50%馏出温度', 'distillation_ep': '终馏点',
        'metal_ni': '镍含量', 'metal_v': '钒含量', 'carbon_residue': '残炭值', 'wax_content': '蜡含量',
        'true_density': '真密度', 'sulfur_content_product': '产品硫含量',
        'CTE_value': 'CTE值', 'microstrength': '微强度', 'ash_content': '灰分', 'volatile_matter': '挥发分',
        # V6.7 D2：上面那批是**字段重命名之前的旧码**，与当前 field_dictionary 里的真实
        # field_code 一个都对不上，于是 .get(target, target) 全部回退成英文代号，前端
        # 「ML 量化预测」卡片显示 prod_needle_coke_cte 这类看不懂的东西。旧码保留是为了
        # 兼容历史模型工件；下面补的是当前真实 field_code。
        # 这里只是**兜底**：渲染层已改为优先查 field_dictionary（权威中文名在库里），
        # 本表主要服务 Excel 导出与离线场景，不要再把它当成唯一人语来源。
        'prod_needle_coke_cte': '煅烧针状焦热膨胀系数',
        'prod_needle_coke_sulfur': '煅烧针状焦硫含量',
        'prod_needle_coke_true_density': '煅烧针状焦真密度',
        'prod_needle_coke_crystallite_size': '煅烧针状焦晶粒尺寸Lc',
        'prod_needle_coke_output_qty': '针状焦产量',
        'prod_light_hc_output_qty': '轻烃产量',
        'h101_outlet_temp': '加热炉出口温度',
        'dc101_top_pressure': '直流塔顶压力',
        'c101_top_temp': 'C101 顶部温度',
        'calcination_temp': '煅烧温度',
    }

    def __init__(self, process_code: str = None, version_run_id: str = None):
        # #18/#25 P2：工艺隔离——每个工艺一个独立引擎实例 + 独立 models/<process_code>/ 目录。
        self._process_code = self.DEFAULT_PROCESS_CODE if process_code is None else process_code
        if not valid_process(self._process_code): raise ValueError('PROCESS_CODE_INVALID')
        _process_dir = os.path.join(ML_MODEL_DIR, self._process_code)
        self._versions_root = os.path.join(_process_dir, VERSIONS_DIR_NAME)
        # V6.8 H10：只读「版本引擎」——模型目录指向 versions/<run_id>/，只用于按版本预测。
        # 它不迁移旧文件、不建目录、不写任何东西（add_samples / clear_data 等写入口不会路由到它）。
        self._version_run_id = None
        if version_run_id is not None:
            vid = self.normalize_version_id(version_run_id)
            if vid is None:
                raise ModelVersionUnavailable('VERSION_ID_INVALID', f'模型版本号不合法：{version_run_id!r}')
            self._version_run_id = vid
            self._model_dir = os.path.join(self._versions_root, vid)
            if not os.path.isdir(self._model_dir):
                raise ModelVersionUnavailable('VERSION_NOT_FOUND', f'模型版本不存在：工艺 {self._process_code} / {vid}')
        else:
            self._model_dir = _process_dir
            os.makedirs(self._model_dir, exist_ok=True)
        # 实例级持久化路径（覆盖旧扁平路径，按工艺隔离）
        self.DATA_POOL_FILE = os.path.join(self._model_dir, 'data_pool.json')
        self.VERSION_LOG_FILE = os.path.join(self._model_dir, 'version_log.json')
        self.VERSION_SNAPSHOTS_DIR = os.path.join(self._model_dir, 'version_snapshots')
        self.MODEL_FILE_PREFIX = os.path.join(self._model_dir, 'xgb_model_')
        self.SCALER_FILE = os.path.join(self._model_dir, 'feature_scaler.pkl')
        self.META_FILE = os.path.join(self._model_dir, 'model_meta.json')
        self.OOD_DETECTOR_FILE = os.path.join(self._model_dir, 'ood_detector.pkl')
        self.CLUSTER_DIR = os.path.join(self._model_dir, 'clusters')
        # 存量扁平文件一次性迁入默认工艺子目录（幂等：已迁移/无源文件则跳过）
        if self._version_run_id is None:
            self._migrate_legacy_flat_files()
        # V6.8 H10：当前内存里这套权重对应的 training_run_id（恢复自 meta / 训练落定时写入）；
        # /predict 回传它，主进程据此核对「实际服务的版本 = 请求的版本」。
        self._loaded_training_run_id = None
        self._support_sample_count = None
        self._lock = threading.Lock()
        # V6.5 R33：纯数据 JSON 工件的"写盘 + 重签清单"必须成对且互斥执行。
        # RLock：_persist_json_artifact 内部还会调用 _resign_trust_manifest。
        self._artifact_lock = threading.RLock()
        self._artifact_integrity = None   # 预热被完整性校验挡下时的结构化原因
        self._artifact_recovery = None    # 冷启动数据池自愈收据（隔离了什么、去了哪里）
        self._status = self.STATUS_IDLE
        self._progress = 0          # 0-100
        self._message = ''
        self._last_metrics = {}     # 最新训练指标
        self._models = {}           # target_name -> xgb.Booster
        self._scaler = None
        self._feature_cols = []
        self._target_cols = []
        self._data_pool = []        # list of sample dicts
        self._next_sid = 1          # P6-8：数据池样本稳定自增 ID（_sid），入池时分配
        self._ml_available = None   # None=未检测, True/False
        self._ml_modules = {}
        # P0-C：ML 依赖/模型恢复必须在服务监听后异步预热。状态查询只读取这些
        # 已有字段，绝不在训练锁内触发 numpy/pandas/xgboost/shap 等重型导入。
        self._prewarm_lock = threading.Lock()
        self._prewarm_done = threading.Event()
        self._prewarm_thread = None
        self._dependency_state = 'alive'
        self._readiness_code = 'SERVICE_ALIVE'
        self._readiness_message = 'ML 服务进程已存活，等待依赖预热'
        self._prewarm_started_at = None
        self._prewarm_finished_at = None
        self._model_restore_pending = False
        self._q10_models = {}             # target -> q10 booster（预测区间下界）
        self._q90_models = {}             # target -> q90 booster（预测区间上界）
        self._feature_medians = {}        # feature -> median（缺失值中位数填充）
        # V6.1 M9：模型工件所依据的稳态窗特征契约 {version, hash}（winfeat.v1…）。
        # None = 契约建立前的旧模型（如实标记 legacy，不伪造对齐）。
        self._window_feature_schema = None
        self._calibration_residuals = {}  # target -> sorted residuals（Conformal 校准）
        self._conformal_method = {}       # W3-6：target -> 'cv_oof' | 'in_sample'
        # V5.5 M2：区间校准与覆盖率评估元数据。校准样本与评估样本必须互斥，
        # 不满足最低样本量时明确 unavailable，而不是用训练内残差伪装为已校准。
        self._interval_calibration = {}
        # B1c：仅当 OOF 分位数预测存在时才填充；旧模型保持空字典并走既有兼容路径。
        self._cqr_calibration = {}
        # C1r：仅使用折外残差构建的 5% 双尾 CVaR 校准工件；旧模型为空即不可用。
        self._cvar_calibration = {}
        self._model_card_evidence = {}
        self._error_drift = {}            # W3-6：target -> ADWIN 误差漂移结论（训练期 OOF 残差）
        self._target_ref_stats = {}
        self._feature_gains = {}
        self._training_coverage = {}
        self._training_ref_stats = {}     # feature -> {mean,std,...}（PSI 参考分布）
        self._config_confirmed = False  # disk cache never authorizes a formal run after restart
        self._config_revision = None
        self._schema_cache_path = os.path.join(self._model_dir,'schema_config.json')
        self._schema_override = None      # {feature_cols, label_cols, model_type}（动态 schema）
        self._model_type = 'xgboost'      # 当前训练使用的算法：xgboost | random_forest | lightgbm
        self._version_log = []            # 训练版本历史（最近 20 条）
        self._ood_detector = None         # IsolationForest OOD 检测器（随主模型同时训练）
        self._mspc = None                 # G1：MSPC（PCA T²/SPE 控制限），随主模型同时训练，model_type 无关
        self._applicability_domain = None # L1：SIMCA/杠杆/kNN 三重应用域工件（基础特征 scaled 空间）
        self._hierarchical_batch_models = {}  # B3h：目标 -> 本地批次随机截距对照模型
        self._hierarchical_batch_field = None
        self._baselines = {}              # P6-5：{target: baseline 字典}（灰箱物理基线，预测时 ŷ=baseline+残差）
        # ADV-4: K-Means 工况分群
        self._cluster_centers = None      # list of lists（K×F，scaled 空间，F=feature_cols 维度，不含 _cluster_id）
        self._cluster_models = {}         # {cluster_id: {target: xgb.Booster}}（仅 cluster_submodels_enabled=True 时非空）
        self._n_clusters = 0             # 当前启用的簇数（0=未分群）
        self._cluster_sample_counts = [] # 各簇样本量
        # P6-4: K-Means 分群改造（防小样本退化）
        self._cluster_feature_active = False     # _cluster_id 是否已作为序数特征训练进全量模型（默认路径）
        self._cluster_submodels_enabled = False  # 簇子模型开关（默认 False；True=旧版 ADV-4 簇子模型路径）
        self._gp_feature_importances = {}        # P6-7：{target: {importances_mean, feature_cols}}（GPR permutation importance）
        # P6-6: 链式多目标（默认关闭）。开启后训练按缺失率升序链式，前序目标的 OOF 预测
        # 作为后续目标的附加特征（列名 __chain_{target}）；预测/SHAP/反推按链序逐目标推。
        self._chained_enabled = False     # 是否启用链式多目标
        self._chain_order = []            # 实际训练成功的目标链序（预测时按此顺序）
        self._chain_cols_for = {}         # target -> [其训练时实际使用的前序链特征目标名]
        self._load_persisted_state()
        if self._version_run_id is None and os.path.isfile(self._schema_cache_path):
            try:
                with open(self._schema_cache_path,encoding='utf-8') as fp: saved=json.load(fp)
                if saved.get('process_code')==self._process_code and valid_revision(saved.get('config_revision')):
                    self._config_revision=saved['config_revision']
                    self._schema_override=saved.get('config') if isinstance(saved.get('config'),dict) else None
            except (ValueError, OSError, TypeError, AttributeError):
                pass  # SQLite is canonical; only the next explicit /set_schema can authorize training.

    def _migrate_legacy_flat_files(self):
        """#18/#25 P2：把工艺隔离前的扁平持久化文件（models/ 根目录）一次性迁入默认工艺子目录。
        仅默认工艺（needle_coke）执行；幂等——目标已存在或源不存在则跳过，绝不覆盖已隔离文件。"""
        if self._process_code != self.DEFAULT_PROCESS_CODE:
            return
        try:
            import shutil
            for src, dst in [
                (self.LEGACY_DATA_POOL_FILE, self.DATA_POOL_FILE),
                (self.LEGACY_SCALER_FILE, self.SCALER_FILE),
                (self.LEGACY_META_FILE, self.META_FILE),
                (self.LEGACY_OOD_DETECTOR_FILE, self.OOD_DETECTOR_FILE),
            ]:
                if os.path.exists(src) and not os.path.exists(dst):
                    shutil.move(src, dst)
            for f in os.listdir(ML_MODEL_DIR):
                if f.startswith('xgb_model_') and f.endswith('.pkl'):
                    s = os.path.join(ML_MODEL_DIR, f)
                    d = os.path.join(self._model_dir, f)
                    if os.path.isfile(s) and not os.path.exists(d):
                        shutil.move(s, d)
            for src_dir, dst_dir in [
                (self.LEGACY_CLUSTER_DIR, self.CLUSTER_DIR),
                (self.LEGACY_VERSION_SNAPSHOTS_DIR, self.VERSION_SNAPSHOTS_DIR),
            ]:
                if os.path.isdir(src_dir) and not os.path.exists(dst_dir):
                    shutil.move(src_dir, dst_dir)
        except Exception as e:
            print(f'[ML] 旧模型文件迁移跳过（非致命）: {e}')

    # ── 公开接口 ──────────────────────────────

    def _readiness_snapshot(self) -> dict:
        with self._prewarm_lock:
            dependency_state = self._dependency_state
            readiness_code = self._readiness_code
            readiness_message = self._readiness_message
            ml_available = self._ml_available
            started_at = self._prewarm_started_at
            finished_at = self._prewarm_finished_at
            artifact_integrity = self._artifact_integrity
            artifact_recovery = self._artifact_recovery
        # 依赖已就绪但尚无模型时，服务仍可训练和走公式降级，不能冒充正式模型 ready。
        model_loaded = len(self._models) > 0
        if dependency_state == 'ready' and not model_loaded:
            return {
                'service_state': 'degraded',
                'readiness_code': 'MODEL_NOT_LOADED',
                'readiness_message': 'ML 依赖已就绪，但当前工艺尚未加载训练模型',
                'retryable': False,
                'ml_available': True,
                'prewarm_started_at': started_at,
                'prewarm_finished_at': finished_at,
                'artifact_integrity': artifact_integrity,
                'artifact_recovery': artifact_recovery,
            }
        return {
            'service_state': dependency_state,
            'readiness_code': readiness_code,
            'readiness_message': readiness_message,
            'retryable': dependency_state in ('alive', 'warming'),
            'ml_available': ml_available,
            'prewarm_started_at': started_at,
            'prewarm_finished_at': finished_at,
            'artifact_integrity': artifact_integrity,
            'artifact_recovery': artifact_recovery,
        }

    def prewarm_dependencies(self) -> dict:
        """锁外导入 ML 依赖并恢复模型；并发调用只允许一个预热线程执行重活。"""
        with self._prewarm_lock:
            if self._dependency_state in ('ready', 'degraded', 'failed'):
                return self._readiness_snapshot_unlocked()
            if self._dependency_state == 'warming':
                return self._readiness_snapshot_unlocked()
            self._dependency_state = 'warming'
            self._readiness_code = 'ML_WARMING'
            self._readiness_message = '正在初始化 ML 依赖与模型'
            self._prewarm_started_at = _now_iso()
            self._prewarm_finished_at = None
            self._prewarm_done.clear()

        try:
            # 关键纪律：重型 import 与模型反序列化全部发生在 _prewarm_lock/self._lock 之外。
            ok, modules = _try_import_ml()
            if not ok:
                error = str(modules.get('error', 'unknown'))
                with self._prewarm_lock:
                    self._ml_available = False
                    self._ml_modules = modules
                    self._dependency_state = 'degraded'
                    self._readiness_code = 'ML_DEPENDENCY_UNAVAILABLE'
                    self._readiness_message = f'ML 依赖不可用: {error}'
                    self._prewarm_finished_at = _now_iso()
                return self._readiness_snapshot()

            # 每个工艺有独立模型目录；依赖导入成功后再恢复该工艺模型。
            self._restore_persisted_model(modules)
            with self._prewarm_lock:
                self._ml_available = True
                self._ml_modules = modules
                self._dependency_state = 'ready'
                self._readiness_code = 'ML_READY'
                self._readiness_message = 'ML 依赖与模型恢复流程已完成'
                self._prewarm_finished_at = _now_iso()
            return self._readiness_snapshot()
        except Exception as e:
            # V6.5 R33：工件完整性失败与"依赖挂了/代码抛了"是两种完全不同的故障，
            # 处置手段也不同（前者要恢复目录或重训，后者要看依赖）。统一压成
            # ML_PREWARM_FAILED 会让主进程只能显示一句无从下手的原文。
            integrity = integrity_cause(e)
            with self._prewarm_lock:
                self._ml_available = False
                self._ml_modules = {'error': str(e)}
                self._dependency_state = 'failed'
                if integrity is not None:
                    self._readiness_code = 'ML_ARTIFACT_INTEGRITY_FAILED'
                    self._readiness_message = (
                        f'ML 工件完整性校验未通过（{integrity.rel_path}）：{integrity}。'
                        f'该文件属于反序列化面或模型元数据，按 fail-closed 拒绝加载；'
                        f'请重新训练该工艺或从可信备份恢复模型目录。')
                    self._artifact_integrity = {
                        'code': integrity.code,
                        'rel_path': integrity.rel_path,
                        'detail': str(integrity),
                        'recoverable': False,
                    }
                else:
                    self._readiness_code = 'ML_PREWARM_FAILED'
                    self._readiness_message = f'ML 预热失败: {e}'
                self._prewarm_finished_at = _now_iso()
            print(f'[ML] 预热失败: {e}')
            traceback.print_exc()
            return self._readiness_snapshot()
        finally:
            self._prewarm_done.set()

    def _readiness_snapshot_unlocked(self) -> dict:
        """调用方已持有 _prewarm_lock 时使用，避免不可重入 Lock 自锁。"""
        return {
            'service_state': self._dependency_state,
            'readiness_code': self._readiness_code,
            'readiness_message': self._readiness_message,
            'retryable': self._dependency_state in ('alive', 'warming'),
            'ml_available': self._ml_available,
            'prewarm_started_at': self._prewarm_started_at,
            'prewarm_finished_at': self._prewarm_finished_at,
            'artifact_integrity': self._artifact_integrity,
            'artifact_recovery': self._artifact_recovery,
        }

    def prewarm_dependencies_async(self):
        """幂等启动后台预热；返回线程供测试/关停观察，不等待重型导入。"""
        with self._prewarm_lock:
            if self._dependency_state in ('warming', 'ready', 'degraded', 'failed'):
                return self._prewarm_thread
            if self._prewarm_thread is not None and self._prewarm_thread.is_alive():
                return self._prewarm_thread
            thread = threading.Thread(
                target=self.prewarm_dependencies,
                name=f'ml-prewarm-{self._process_code}',
                daemon=True,
            )
            self._prewarm_thread = thread
        thread.start()
        return thread

    def check_ml_available(self) -> bool:
        """业务路径按需等待既有预热；状态查询不得调用本方法。"""
        with self._prewarm_lock:
            state = self._dependency_state
            available = self._ml_available
        if state == 'alive':
            self.prewarm_dependencies()
        elif state == 'warming':
            # 业务调用维持既有严格超时，由 bridge 负责中止请求；这里只等待唯一预热线程，
            # 不重复导入、不持有训练锁。正常预热完成后立即返回。
            self._prewarm_done.wait()
        with self._prewarm_lock:
            return bool(self._ml_available if self._ml_available is not None else available)

    def get_status(self) -> dict:
        readiness = self._readiness_snapshot()
        with self._lock:
            status = {
                'status': self._status,
                'progress': self._progress,
                'message': self._message,
                'sample_count': len(self._data_pool),
                'model_loaded': len(self._models) > 0,
                'targets': self._target_cols,
                'feature_count': len(self._feature_cols),
                'metrics': self._last_metrics,
                'training_coverage': self._training_coverage,
                'training_code': (
                    'TRAINING_IN_PROGRESS' if self._status == self.STATUS_TRAINING
                    else 'TRAINING_FAILED' if self._status == self.STATUS_FAILED
                    else 'TRAINING_IDLE'
                ),
            }
        status.update(readiness)
        return status

    def get_model_card_evidence(self) -> dict:
        """K4 只读工件；旧模型或无独立评估时明确不可用。"""
        with self._lock:
            if not self._model_card_evidence:
                return {'ok': True, 'available': False,
                        'reason': '当前模型没有 K4 独立评估工件；请重新训练，不能由历史聚合指标补造'}
            return {'ok': True, 'available': True, 'targets': self._model_card_evidence}

    def add_samples(self, samples: list, training_run_id: str = None,
                    replace_pool: bool = False, feature_schema_hash: str = None, config_revision=None, validation_override=None) -> dict:
        """追加 JSON 样本到数据池，异步触发训练。

        V6.7 J30：`feature_schema_hash` 是本批样本的稳态窗特征契约哈希（winfeat.vN）。
        同名特征列在升版后语义会变（例：`window.mean` 从整窗均值改为时滞时段均值），
        两套口径混进同一个池等于让模型同时学两套自变量定义——指标照样算得出来，
        但没有一个数可解释。TS 侧已在升版时整池替换；这里是侧车自己的那道闸，
        不依赖调用方做对事。
        """
        if not samples:
            return {'ok': False, 'error': '样本列表为空'}
        # 时间衰减：为每条新样本打上采集时间戳（_recorded_at），供训练时计算权重衰减
        from datetime import datetime, timezone
        now_iso = datetime.now(timezone.utc).isoformat()
        stamped = []
        for s in samples:
            if '_recorded_at' not in s or (feature_schema_hash and not s.get('_wf_hash')):
                s = dict(s)
                s.setdefault('_recorded_at', now_iso)
                # 口径身份随样本一起落盘：池是跨进程存活的缓存，重启后仍要认得出
                # 每一行是按哪一版契约装配的。
                if feature_schema_hash:
                    s['_wf_hash'] = feature_schema_hash
            stamped.append(s)
        # M2：必须先取得训练槽位再写数据池。旧逻辑会在已有训练时先追加样本、随后
        # _start_training_async 静默不启 worker，导致某个实验作业的数据无 run_id 收据可追溯。
        with self._lock:
            if config_revision is not None and (not valid_revision(config_revision) or not self._config_confirmed or config_revision!=self._config_revision):
                return {'ok':False,'code':'TRAINING_CONFIG_REVISION_MISMATCH','error':'训练配置已变更或尚未由主进程确认'}
            try: captured = run_config(self._schema_override, validation_override)
            except ValueError as exc: return {'ok':False,'code':str(exc),'error':'临时验证策略不符合已审配置'}
            if self._status == self.STATUS_TRAINING:
                return {'ok': False, 'error': '已有训练进行中，未写入数据池；请稍后重试'}
            self._status = self.STATUS_TRAINING
            self._progress = 0
            self._message = '准备训练数据…'
            # V6.7 J30：混口径整体拒收。只比对**带哈希**的行：没有 _wf_hash 的是
            # 升版前留下的运行缓存或 Excel 样本，无从断定口径，不能拿"未知"当"冲突"
            # 去阻断正常训练（它们会被 TS 侧的整池替换清掉）。replace_pool 时池会被
            # 清空，不存在混的问题。
            if feature_schema_hash and not replace_pool:
                conflicting = sorted({
                    str(p.get('_wf_hash')) for p in self._data_pool
                    if p.get('_wf_hash') and str(p.get('_wf_hash')) != feature_schema_hash
                })
                if conflicting:
                    self._status = self.STATUS_FAILED
                    self._message = '特征契约不一致，未写入数据池'
                    others = ", ".join(h[:12] for h in conflicting)
                    return {
                        'ok': False,
                        'code': 'ML_FEATURE_SCHEMA_MIXED',
                        'error': (f'数据池内已有按其它特征契约装配的样本（{others}…），'
                                  f'本次为 {feature_schema_hash[:12]}…；两套口径混训会让同名特征列'
                                  '同时代表两种含义，已整体拒收——请整池重建后再训练'),
                        'pool_schema_hashes': conflicting,
                        'incoming_schema_hash': feature_schema_hash,
                    }
            # V6.1 M5：正式批次感知入口由 SQLite 快照重建完整有效池后以 replace_pool
            # 送入。data_pool.json 仅是 Python 运行缓存，不再是唯一事实源；失效样本因未
            # 出现在 SQLite 重建结果中而被真正移出内存和缓存。
            # R33：池写盘现在与清单重签成对进行，任一步失败必须整体回滚到调用前的
            # 内存状态——否则内存池已变、磁盘池没变（或反过来），下一次落盘会把这份
            # 中间态固化下去。
            pool_before = list(self._data_pool)
            sid_before = self._next_sid
            if replace_pool:
                self._data_pool = []
                self._next_sid = 1
            # 按 _task_id 去重：带任务 ID 的样本覆盖池中同 ID 旧样本，使"从归档训练"幂等，
            # 避免重复点击导致同一归档任务样本不断累积、污染训练分布。
            # （Excel 样本无 _task_id，不参与去重，原样保留。）
            incoming_ids = {s.get('_task_id') for s in stamped if s.get('_task_id') is not None}
            if incoming_ids:
                self._data_pool = [p for p in self._data_pool if p.get('_task_id') not in incoming_ids]
            # P6-8：为没有 _sid 的新样本分配稳定自增 ID（入池时唯一，快照可复现）
            for s in stamped:
                if '_sid' not in s:
                    s['_sid'] = self._next_sid
                    self._next_sid += 1
            self._data_pool.extend(stamped)
            try:
                self._save_data_pool()
            except Exception as persist_error:
                self._data_pool = pool_before
                self._next_sid = sid_before
                self._status = self.STATUS_FAILED
                self._message = f'数据池落盘失败: {persist_error}'
                print(f'[ML] 数据池落盘失败，未启动训练: {persist_error}')
                return {'ok': False,
                        'code': 'ML_DATA_POOL_PERSIST_FAILED',
                        'error': f'数据池落盘失败，未写入且未启动训练: {persist_error}'}
            count = len(self._data_pool)
        t = threading.Thread(target=self._train_worker, args=('json_samples',),
                             kwargs={'training_run_id': training_run_id, 'schema_snapshot':captured}, daemon=True)
        t.start()
        return {'ok': True, 'added': len(samples), 'total': count, 'process_code':self._process_code, 'config_revision':config_revision, 'validation_mode':captured.get('validation_mode')}

    def train_from_excel(self, file_path: str) -> dict:
        """从 Excel 文件加载样本并异步训练"""
        if not self.check_ml_available():
            return {'ok': False, 'error': f'ML 依赖未安装: {self._ml_modules.get("error", "unknown")}'}
        if not os.path.exists(file_path):
            return {'ok': False, 'error': f'文件不存在: {file_path}'}
        with self._lock:
            if self._status == self.STATUS_TRAINING:
                return {'ok': False, 'error': '正在训练中，请稍后'}
        self._start_training_async('excel', file_path=file_path)
        return {'ok': True, 'message': '已启动 Excel 训练任务'}

    def clear_data(self) -> dict:
        """清空数据池并删除所有模型文件"""
        with self._lock:
            if self._status == self.STATUS_TRAINING:
                return {'ok': False, 'error': '训练进行中，无法清空'}
            self._data_pool = []
            self._models = {}
            self._scaler = None
            self._feature_cols = []
            self._target_cols = []
            self._last_metrics = {}
            self._status = self.STATUS_IDLE
            self._progress = 0
            self._message = '数据池已清空'
            # 同步清空训练版本历史（否则会残留指向已删除模型的过期记录）
            self._version_log = []
        # 清空内存中的 OOD 检测器
        self._ood_detector = None
        # 删除持久化文件
        for path in [self.DATA_POOL_FILE, self.VERSION_LOG_FILE, self.SCALER_FILE, self.META_FILE, self.OOD_DETECTOR_FILE]:
            try:
                if os.path.exists(path):
                    os.remove(path)
            except Exception:
                pass
        # 删除本工艺模型文件（#18/#25 P2：仅清本工艺子目录，不影响其它工艺）
        try:
            for f in os.listdir(self._model_dir):
                if f.startswith('xgb_model_') and f.endswith('.pkl'):
                    try:
                        os.remove(os.path.join(self._model_dir, f))
                    except Exception:
                        pass
        except Exception:
            pass
        # V6.8 H10：清空是显式的整体重置——按版本保留的模型一并删除（否则会留下无人可见、仍可被
        # 带 training_run_id 的预测加载的旧权重）。工艺目录清单本就不含 versions/，无需重签。
        try:
            if os.path.isdir(self._versions_root) and not os.path.islink(self._versions_root):
                shutil.rmtree(self._versions_root, ignore_errors=True)
        except Exception:
            pass
        # R33：删文件同样会让清单与磁盘对不上（清单仍登记已删除的工件 →
        # 下次校验报"文件缺失"）。清空后立即按磁盘实际内容重签，保持成对。
        try:
            with self._artifact_lock:
                write_trust_manifest(self._model_dir)
        except Exception as e:
            print(f'[ML] 清空后重签工件清单失败: {e}')
        return {'ok': True, 'message': '数据池和模型已全部清空'}

    def export_template(self, output_path: str, feature_cols=None, label_cols=None, col_meta=None) -> dict:
        """生成训练样本 Excel 模板文件。

        #4：模板列按当前工艺动态生成。主进程按该工艺 field_dictionary 传入
        feature_cols/label_cols 与 col_meta（{field_code:{cn,unit}}）。缺省则回退针状焦硬编码模板。
        """
        if not self.check_ml_available():
            return {'ok': False, 'error': f'ML 依赖未安装: {self._ml_modules.get("error", "unknown")}'}

        try:
            from openpyxl import Workbook
            from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
            from openpyxl.utils import get_column_letter

            cn_labels = {
                'density_20': '20℃密度', 'sulfur_content': '硫含量', 'nitrogen_content': '氮含量',
                'acid_value': '酸值', 'flash_point': '闪点', 'viscosity_50': '50℃黏度',
                'distillation_ibp': '初馏点', 'distillation_50pct': '50%馏出温度', 'distillation_ep': '终馏点',
                'metal_ni': '镍含量', 'metal_v': '钒含量', 'carbon_residue': '残炭值', 'wax_content': '蜡含量',
                'true_density': '真密度', 'sulfur_content_product': '产品硫含量',
                'CTE_value': 'CTE值', 'microstrength': '微强度', 'ash_content': '灰分', 'volatile_matter': '挥发分',
            }
            format_hints = {
                'density_20': 'g/cm³（如 1.02）', 'sulfur_content': '%（如 0.5）',
                'nitrogen_content': '%（如 0.3）', 'acid_value': 'mgKOH/g（如 1.2）',
                'flash_point': '℃（如 95）', 'viscosity_50': 'mm²/s（如 50）',
                'distillation_ibp': '℃（如 280）', 'distillation_50pct': '℃（如 380）',
                'distillation_ep': '℃（如 520）', 'metal_ni': 'mg/kg（如 5）',
                'metal_v': 'mg/kg（如 8）', 'carbon_residue': '%（如 12）',
                'wax_content': '%（如 4）', 'true_density': 'g/cm³（如 2.08）',
                'sulfur_content_product': '%（如 0.4）', 'CTE_value': '×10⁻⁶/℃（如 4.5）',
                'microstrength': '%（如 95）', 'ash_content': '%（如 0.3）', 'volatile_matter': '%（如 8）',
            }
            sample_rows = [
                [1.02, 0.5, 0.3, 1.2, 95, 50, 280, 380, 520, 5, 8, 12, 4, 2.08, 0.4, 4.5, 95, 0.3, 8],
                [1.01, 0.6, 0.35, 1.5, 92, 55, 285, 385, 525, 6, 9, 13, 4.5, 2.07, 0.45, 4.4, 94, 0.32, 8.5],
                [1.03, 0.45, 0.28, 1.1, 98, 48, 275, 375, 515, 4.5, 7.5, 11.5, 3.8, 2.09, 0.38, 4.6, 95.5, 0.28, 7.5],
            ]

            # ── #4：有效列（优先级：已应用 schema_override > 调用方传入 field_dictionary 列 > 针状焦硬编码）──
            # 若该工艺尚未应用 schema 但传入了动态列，则顺带写入 _schema_override，
            # 保证「导出模板→填数→train_from_excel」往返时 _load_excel / 训练用同一套列。
            _ov = self._schema_override or {}
            if _ov.get('feature_cols') or _ov.get('label_cols'):
                eff_features = list(_ov.get('feature_cols') or [])
                eff_labels = list(_ov.get('label_cols') or [])
                is_dynamic = True
            elif feature_cols or label_cols:
                eff_features = list(feature_cols or [])
                eff_labels = list(label_cols or [])
                is_dynamic = True
            else:
                eff_features = list(self.EXCEL_FEATURE_COLS)
                eff_labels = list(self.EXCEL_LABEL_COLS)
                is_dynamic = False

            # 中文名/单位提示：内置针状焦表打底，调用方 col_meta 覆盖（动态列据此显示中文名/单位）
            if col_meta:
                for _fc, _m in col_meta.items():
                    if not isinstance(_m, dict):
                        continue
                    if _m.get('cn'):
                        cn_labels[_fc] = _m['cn']
                    _u = _m.get('unit')
                    if _u:
                        format_hints[_fc] = str(_u) + '（数值）'

            # 动态列无法编造合理示例 → 仅保留表头 3 行；针状焦默认模板保留示例数据
            if is_dynamic:
                sample_rows = []

            wb = Workbook()
            ws = wb.active
            ws.title = '训练样本模板'

            all_cols = eff_features + eff_labels
            n_feat = len(eff_features)

            header_font = Font(bold=True, color='FFFFFF', size=11)
            feature_fill = PatternFill('solid', fgColor='1976D2')
            label_fill = PatternFill('solid', fgColor='66BB6A')
            cn_fill = PatternFill('solid', fgColor='E3F2FD')
            hint_font = Font(italic=True, color='666666', size=10)
            hint_fill = PatternFill('solid', fgColor='FFF8E1')
            sample_font = Font(color='9E9E9E', size=10, italic=True)
            border = Border(
                left=Side(style='thin', color='CCCCCC'),
                right=Side(style='thin', color='CCCCCC'),
                top=Side(style='thin', color='CCCCCC'),
                bottom=Side(style='thin', color='CCCCCC'),
            )
            center = Alignment(horizontal='center', vertical='center')

            # 第1行: 英文字段名
            for i, col in enumerate(all_cols):
                cell = ws.cell(row=1, column=i + 1, value=col)
                cell.font = header_font
                cell.fill = feature_fill if i < n_feat else label_fill
                cell.alignment = center
                cell.border = border

            # 第2行: 中文标签
            for i, col in enumerate(all_cols):
                cell = ws.cell(row=2, column=i + 1, value=cn_labels.get(col, col))
                cell.fill = cn_fill
                cell.alignment = center
                cell.border = border
                cell.font = Font(bold=True, size=10)

            # 第3行: 格式提示
            for i, col in enumerate(all_cols):
                cell = ws.cell(row=3, column=i + 1, value=format_hints.get(col, '数值'))
                cell.font = hint_font
                cell.fill = hint_fill
                cell.alignment = center
                cell.border = border

            # 第4-6行: 示例数据
            for row_idx, sample in enumerate(sample_rows):
                for col_idx, val in enumerate(sample):
                    cell = ws.cell(row=4 + row_idx, column=col_idx + 1, value=val)
                    cell.font = sample_font
                    cell.alignment = center
                    cell.border = border

            # 标记示例行（仅当有示例数据时）
            if sample_rows:
                ws.cell(row=4, column=len(all_cols) + 1, value='← 示例数据，请删除后填入真实数据').font = Font(color='F44336', italic=True, size=10)

            # 列宽自适应
            for i, col in enumerate(all_cols):
                ws.column_dimensions[get_column_letter(i + 1)].width = max(14, len(cn_labels.get(col, col)) + 4)
            ws.column_dimensions[get_column_letter(len(all_cols) + 1)].width = 32

            # 冻结前 3 行
            ws.freeze_panes = 'A4'

            # 第二个 sheet: 使用说明
            ws2 = wb.create_sheet('使用说明')
            instructions = [
                ['工智策 — ML 训练样本模板使用说明'],
                [''],
                ['一、文件结构'],
                ['  第 1 行 (蓝/绿底)：英文字段名（导入时按此识别，请勿修改）'],
                ['  第 2 行 (浅蓝底)：中文标签（仅供阅读，导入时跳过）'],
                ['  第 3 行 (浅黄底)：数据格式提示（仅供阅读，导入时跳过）'],
                ['  第 4 行起：训练样本数据（示例数据请删除后填入真实数据）'],
                [''],
                ['二、列含义'],
                ['  前 ' + str(n_feat) + ' 列（蓝色表头）：特征列 — 原料指标 + 工艺参数 = 模型输入'],
                ['  后 ' + str(len(eff_labels)) + ' 列（绿色表头）：标签列 — 产品质量指标 = 模型输出'],
                [''],
                ['三、数据要求'],
                ['  1. 至少 5 条有效样本才能启动训练'],
                ['  2. 建议 30 条以上以获得稳定的模型（R² ≥ 0.7）'],
                ['  3. 推荐 100 条以上以获得高质量模型（R² ≥ 0.85）'],
                ['  4. 缺失值留空即可（系统将按训练集中位数填充）'],
                ['  5. 单位需与"格式提示"一致，否则模型将产生量纲错误'],
                [''],
                ['四、特征列详细说明'],
            ]
            for k in eff_features:
                instructions.append(['  ' + k + '  =  ' + cn_labels.get(k, k) + '  (' + format_hints.get(k, '数值') + ')'])
            instructions.append([''])
            instructions.append(['五、标签列详细说明'])
            for k in eff_labels:
                instructions.append(['  ' + k + '  =  ' + cn_labels.get(k, k) + '  (' + format_hints.get(k, '数值') + ')'])
            instructions.append([''])
            instructions.append(['六、保存格式'])
            instructions.append(['  请保存为 .xlsx 格式（Excel 2007+）'])
            instructions.append(['  不要修改第 1 行的英文字段名，否则导入会失败'])

            for row in instructions:
                ws2.append(row)
            ws2.column_dimensions['A'].width = 80
            ws2.cell(row=1, column=1).font = Font(bold=True, size=14, color='1976D2')

            # 保存
            output_dir = os.path.dirname(output_path)
            if output_dir:
                os.makedirs(output_dir, exist_ok=True)
            wb.save(output_path)

            return {
                'ok': True,
                'file_path': output_path,
                'feature_count': n_feat,
                'label_count': len(eff_labels),
                'sample_count': len(sample_rows),
                'message': '模板已生成',
            }
        except Exception as e:
            traceback.print_exc()
            return {'ok': False, 'error': f'模板生成失败: {str(e)}'}

    def _append_cluster_feature(self, X_scaled):
        """P6-4：若训练时已将 _cluster_id 作为序数特征加入（cluster_feature_active），
        按已保存的簇中心（self._cluster_centers，N 维 scaled 空间，N=len(self._feature_cols)）
        为每行最近邻归簇，追加为第 N+1 列；否则原样返回（向后兼容：未分群 / 簇子模型路径无需此列）。
        ⚠ 契约：训练侧 X_scaled 在 K-Means 之后、section 4 训练与 OOD 拟合之前完成同样的列追加，
        本方法是 predict/SHAP/reverse_infer 三处的唯一对应实现，维度必须与训练时一致。"""
        if not self._cluster_feature_active:
            return X_scaled
        np = self._ml_modules['np']
        return encode_centers(X_scaled,self._cluster_centers,8)

    def _chain_augment_batch(self, X_base_cluster, target, raw_unscaled=None):
        """P6-6：为 batch 矩阵 X_base_cluster（M×D=base(+cluster) 维）按链序前向预测 target
        所需的 chain 特征列并追加，返回 (M×(D+k)) 矩阵（k=该 target 的前序链特征数）。
        chain 值 = 前序目标的完整预测（残差 + 基线，raw_unscaled 提供且该前序目标有基线时）。
        仅 _chained_enabled 时有意义；非链式或无前序时原样返回。
        ⚠ 契约：列追加顺序必须与训练侧 chain_cols_for[target] 一致（均为 chain_order 前缀）。
        供 reverse_infer / suggest_sampling 等 batch 路径使用（predict/SHAP 走各自的单行实现）。"""
        if not self._chained_enabled or not self._chain_order:
            return X_base_cluster
        cc = self._chain_cols_for.get(target, [])
        if not cc:
            return X_base_cluster
        np = self._ml_modules['np']
        xgb = self._ml_modules.get('xgb')
        base = np.asarray(X_base_cluster, dtype=np.float32)
        raw = np.asarray(raw_unscaled, dtype=np.float32) if raw_unscaled is not None else None
        vals = {}   # earlier target -> np.array(M) 完整预测值
        for et in self._chain_order:
            if et == target:
                break
            if et not in self._models:
                continue
            et_cc = self._chain_cols_for.get(et, [])
            if any(c not in vals for c in et_cc): raise EvidenceUnavailable('CHAIN_PREDECESSOR_UNAVAILABLE')
            if et_cc:
                extra = np.column_stack([vals[c] for c in et_cc]).astype(np.float32)
                X_et = np.hstack([base, extra])
            else:
                X_et = base
            resid = np.asarray(_predict_model(self._models[et], X_et, self._model_type, xgb), dtype=np.float32)
            bl = self._baselines.get(et)
            if bl:
                if raw is None: raise EvidenceUnavailable('CHAIN_BASELINE_INPUT_UNAVAILABLE')
                bvals=_baselines.eval_baseline_batch(np,bl,self._feature_cols,raw)
                resid=resid+np.asarray(bvals,dtype=np.float32)
            vals[et] = resid
        usable = [c for c in cc if c in vals]
        if len(usable)!=len(cc): raise EvidenceUnavailable('CHAIN_PREDECESSOR_UNAVAILABLE')
        extra_t = np.column_stack([vals[c] for c in usable]).astype(np.float32)
        return np.hstack([base, extra_t])

    def predict_with_model(self, context: dict):
        """使用已训练模型预测，包含分位数区间和 Conformal 置信区间"""
        if not self._models or not self._scaler or not self._feature_cols:
            return None
        try:
            np  = self._ml_modules['np']
            xgb = self._ml_modules['xgb']
            features = self._extract_features_from_context(context)
            if features is None:
                return None
            # V6.1 M9：特征契约对齐判定先于推理——契约漂移（版本/哈希不一致）时
            # 特征派生规则可能已变，继续推理等于拿错值算，必须结构化阻断；
            # 稳态窗特征缺失则不阻断但随结果显式 degraded（TC61-NEG-032）。
            feature_alignment = self.compute_feature_alignment(context)
            if feature_alignment['blockers']:
                return {'blocked': True,
                        'error': '特征契约不一致，拒绝在漂移契约上静默预测：'
                                 + '; '.join(feature_alignment['blockers']),
                        'feature_alignment': feature_alignment}
            X_scaled = self._scaler.transform(np.array([features]))
            _mspc_input = X_scaled[0].copy()  # G1：N 维基础特征（追加 _cluster_id 之前），供 MSPC 评分

            # ── ADV-4/P6-4: 最近邻工况簇判定（基于追加 _cluster_id 列前的 N 维 scaled 特征）──
            cluster_id_used = None
            if self._cluster_centers:
                try:
                    x_vec = X_scaled[0]
                    dists_to_centers = [
                        float(np.sum((x_vec - np.array(c)) ** 2))
                        for c in self._cluster_centers
                    ]
                    cluster_id_used = int(np.argmin(dists_to_centers))
                except Exception:
                    cluster_id_used = None

            # P6-4: 若训练时 _cluster_id 已作为序数特征加入全量模型，此处追加该列（N -> N+1 维）
            X_scaled = self._append_cluster_feature(X_scaled)

            # P6-5：基线求值用的原始特征字典（基线在原始空间拟合）
            _feat_dict = {self._feature_cols[i]: features[i] for i in range(len(self._feature_cols))} if features is not None else {}
            _baseline_active = False

            results = {}
            # ── P6-6 链式多目标：按链序逐目标推，前序目标预测值作为后续 chain 特征 ──
            _chain_on = bool(self._chained_enabled and self._chain_order)
            _chain_vals = {}   # target -> 完整预测值（供后续链特征）
            if _chain_on:
                _iter_targets = [(t, self._models[t]) for t in self._chain_order if t in self._models]
                # 兜底：未在链序中的模型（理论不应出现）追加在末尾，不参与链
                for _t, _b in self._models.items():
                    if _t not in self._chain_order:
                        _iter_targets.append((_t, _b))
            else:
                _iter_targets = list(self._models.items())
            for target, booster in _iter_targets:
                # P6-6：构造该目标的输入（base+cluster 后追加前序链特征列）
                if _chain_on:
                    _cc = self._chain_cols_for.get(target, [])
                    if _cc:
                        if any(c not in _chain_vals or not np.isfinite(_chain_vals[c]) for c in _cc):
                            return {'blocked':True,'blocked_code':'CHAIN_PREDECESSOR_UNAVAILABLE','error':'缺少可信前序目标预测'}
                        _extra = np.array([[_chain_vals[et] for et in _cc]], dtype=np.float32)
                        X_in = np.hstack([np.asarray(X_scaled, dtype=np.float32), _extra])
                    else:
                        X_in = X_scaled
                else:
                    X_in = X_scaled
                _residual = float(_predict_model(booster, X_in, self._model_type, xgb)[0])
                # ── P6-5 灰箱：ŷ = 物理基线(x) + ML 残差(x) ──
                _bl = self._baselines.get(target)
                _baseline_val = float(_baselines.eval_baseline_row(_bl, _feat_dict)) if _bl else 0.0
                if _bl:
                    _baseline_active = True
                pred = _baseline_val + _residual
                if _chain_on:
                    _chain_vals[target] = pred   # 完整预测值供后续目标作为链特征
                # 分位数区间（仅 XGBoost 有分位数子模型）；残差空间 → 加回基线
                q10 = q90 = None
                if self._model_type == 'xgboost':
                    dmat = xgb.DMatrix(X_in)
                    if target in self._q10_models:
                        q10 = float(self._q10_models[target].predict(dmat)[0]) + _baseline_val
                    if target in self._q90_models:
                        q90 = float(self._q90_models[target].predict(dmat)[0]) + _baseline_val
                elif self._model_type == 'gaussian_process':
                    # P6-7：GPR σ 直接生成 90% 预测区间（mean ± 1.645σ，残差空间 → 加回基线）
                    try:
                        _gp_mean, _gp_std = booster.predict(X_in, return_std=True)
                        _gp_std_val = float(_gp_std[0])
                        q10 = round(_residual - 1.645 * _gp_std_val + _baseline_val, 4)
                        q90 = round(_residual + 1.645 * _gp_std_val + _baseline_val, 4)
                    except Exception:
                        pass  # 保留 q10/q90=None，由 conformal 兜底
                # Select one score family and one margin, never an absolute residual on top of CQR.
                _interval_evidence=dict(self._interval_calibration.get(target) or {})
                _adaptive=_interval_evidence.get('adaptive') or {}
                cqr_source=None
                conf_lo=conf_hi=None
                if _interval_evidence.get('status')=='available':
                    _is_cqr = target in self._cqr_calibration
                    _quantiles = q10 is not None and q90 is not None
                    if not _is_cqr or _quantiles:
                        _chosen=calibrate_interval(pred,q10 if _is_cqr else None,q90 if _is_cqr else None,
                                                   _adaptive,context=context,process_code=self._process_code)
                        if _chosen.get('status')=='available':
                            conf_lo,conf_hi=_chosen['lower'],_chosen['upper']
                            cqr_source=_chosen.get('source') if _is_cqr else None
                            _interval_evidence.update(adaptive_status='available',adaptive_source=_chosen.get('source'),
                                adaptive_margin=_chosen.get('margin'),adaptive_scope_key=_chosen.get('scope_key'),
                                score_family='quantile_nonconformity' if _is_cqr else 'point_absolute_residual')
                if conf_lo is None: _interval_evidence.update(status='unavailable',calibrated=False)

                results[target] = {
                    'value':   round(pred, 4),
                    'target_scale': self._target_ref_stats.get(target,{}).get('std'),
                    'q10':     round(q10, 4) if q10 is not None else None,
                    'q90':     round(q90, 4) if q90 is not None else None,
                    'conf_lo': conf_lo,
                    'conf_hi': conf_hi,
                    # V5.5 M2：只有 isolated_oof 才表示校准/评估集互斥；unavailable
                    # 表示当前不应展示 Conformal 区间。
                    'conf_method': self._conformal_method.get(target),
                    'interval_calibration': _interval_evidence,
                    'cqr_source': cqr_source,
                    # P6-5：灰箱分解（无基线时 null）
                    'baseline_value':      round(_baseline_val, 4) if _bl else None,
                    'residual_correction': round(_residual, 4) if _bl else None,
                }

            # ── ADV-4: 工况簇子模型精化点预测（仅 cluster_submodels_enabled=True 时 self._cluster_models 非空）──
            if self._cluster_models and cluster_id_used is not None:
                try:
                    c_models = self._cluster_models.get(cluster_id_used, {})
                    for target, c_booster in c_models.items():
                        # P6-5：簇子模型在原始 y 上训练，与灰箱残差路径范式不一致 → 该目标跳过精化
                        if target in self._baselines:
                            continue
                        if target in results:
                            c_pred = float(c_booster.predict(xgb.DMatrix(X_scaled))[0])
                            # 使用簇模型的预测值（点估计），保留全局模型的分位数区间
                            results[target]['value'] = round(c_pred, 4)
                            results[target]['cluster_refined'] = True
                except Exception as _ce:
                    pass  # 簇预测失败时保留全局模型结果

            # ── OOD 检测 ──
            ood_status = 'unknown'
            ood_score = None
            if self._ood_detector is not None:
                try:
                    score = float(self._ood_detector.score_samples(X_scaled)[0])
                    ood_score = round(score, 4)
                    # 阈值分类：score_samples 越大越正常（最大约 0），越小越异常（最小约 -0.7）
                    if score >= -0.1:
                        ood_status = 'in_dist'
                    elif score >= -0.3:
                        ood_status = 'near_boundary'
                    else:
                        ood_status = 'out_of_dist'
                except Exception as e:
                    print(f'[ML OOD] 评分失败: {e}')

            # H5: the auditable three-detector application domain is the
            # authoritative OOD label. IsolationForest's signed score remains
            # diagnostic evidence only and cannot classify a point as safe.
            applicability_domain = score_applicability_domain(
                np, self._applicability_domain, _mspc_input, self._mspc, _mspc_score)
            _ad_level = str((applicability_domain or {}).get('level') or 'UNKNOWN').upper()
            _ad_ood_map = {
                'IN_DOMAIN': 'in_dist',
                'NEAR_BOUNDARY': 'near_boundary',
                'OUT_OF_DOMAIN': 'out_of_dist',
                'UNKNOWN': 'unknown',
            }
            ood_status = _ad_ood_map.get(_ad_level, 'unknown')

            # H2：已配置机理基线时，OOD 不是一个展示标签，而是组合策略。
            # out_of_dist 只允许已批准基线主导；unknown/异常或组合非有限直接阻断，
            # 绝不回退公式、0 或旧预测。
            if self._baselines:
                _schema_info = self._window_feature_schema if isinstance(self._window_feature_schema, dict) else None
                _schema_hash = (_schema_info or {}).get('hash')
                _hybrid_version = f'{self._model_type}-v2.0.0'
                if not isinstance(_schema_hash, str) or not _schema_hash.strip():
                        return {
                            'blocked': True,
                            'blocked_code': 'HYBRID_COMPOSITION_BLOCKED',
                            'error': 'H2 灰箱组合阻断：模型缺少 feature schema hash',
                        'hybrid_evidence': {
                            'contract': 'hybrid_model.v1',
                            'status': 'BLOCKED',
                            'failure_code': 'SCHEMA_MISMATCH',
                            'ood_status': ood_status,
                        },
                        'feature_alignment': feature_alignment,
                    }
                for _target, _result in results.items():
                    if _target not in self._baselines:
                        continue
                    _composed = _baselines.compose_prediction(
                        _result.get('baseline_value'),
                        _result.get('residual_correction'),
                        ood_status,
                        True,
                        _hybrid_version,
                        _schema_hash,
                    )
                    _evidence = {
                        'contract': 'hybrid_model.v1',
                        'status': _composed.get('status'),
                        'failure_code': _composed.get('failure_code'),
                        'baseline_value': _composed.get('baseline_value'),
                        'residual_value': _composed.get('residual_value'),
                        'residual_applied': bool(_composed.get('residual_applied')),
                        'ood_status': ood_status,
                        'model_version': _hybrid_version,
                        'feature_schema_hash': _schema_hash,
                    }
                    _result['hybrid_evidence'] = _evidence
                    if _composed.get('status') == 'BLOCKED':
                        return {
                            'blocked': True,
                            'blocked_code': 'HYBRID_COMPOSITION_BLOCKED',
                            'error': f'H2 灰箱组合阻断[{_target}]：{_composed.get("failure_code")}',
                            'hybrid_evidence': _evidence,
                            'feature_alignment': feature_alignment,
                        }
                    if _composed.get('status') == 'BASELINE_ONLY':
                        _result['value'] = round(float(_composed['value']), 4)
                        _result['q10'] = None
                        _result['q90'] = None
                        _result['conf_lo'] = None
                        _result['conf_hi'] = None
                        _result['conf_method'] = None
                        _result['interval_calibration'] = {
                            'status': 'unavailable',
                            'calibrated': False,
                            'reason': 'H2_BASELINE_ONLY_OOD',
                        }

            # ── G1 MSPC：T²/SPE 多变量监控 + 超限贡献图（与 OOD 并列，线性可解释口径）──
            mspc_result = None
            if self._mspc is not None:
                try:
                    t2, spe, t2c, spec = _mspc_score(np, self._mspc, _mspc_input)
                    t2_lim = float(self._mspc.get('t2_limit_95', float('inf')))
                    spe_lim = float(self._mspc.get('spe_limit_95', float('inf')))
                    t2_exc = t2 > t2_lim
                    spe_exc = spe > spe_lim
                    contributions = []
                    if t2_exc or spe_exc:
                        # 超限时输出各变量贡献排序（SPE 超限用残差贡献，否则用 T² 贡献）
                        base = spec if spe_exc else t2c
                        fcols = self._mspc.get('feature_cols') or self._feature_cols
                        order = sorted(range(min(len(base), len(fcols))), key=lambda j: -abs(base[j]))[:8]
                        contributions = [{'feature': fcols[j], 'contribution': round(float(base[j]), 4)} for j in order]
                    mspc_result = {
                        't2': round(t2, 4), 'spe': round(spe, 4),
                        't2_limit': (round(t2_lim, 4) if math.isfinite(t2_lim) else None),
                        'spe_limit': (round(spe_lim, 4) if math.isfinite(spe_lim) else None),
                        't2_limit_99': (round(float(self._mspc.get('t2_limit_99', float('inf'))), 4)
                                        if math.isfinite(float(self._mspc.get('t2_limit_99', float('inf')))) else None),
                        'spe_limit_99': (round(float(self._mspc.get('spe_limit_99', float('inf'))), 4)
                                         if math.isfinite(float(self._mspc.get('spe_limit_99', float('inf')))) else None),
                        't2_exceeded': bool(t2_exc), 'spe_exceeded': bool(spe_exc),
                        'exceeded': bool(t2_exc or spe_exc),
                        'n_components': self._mspc.get('n_components'),
                        'contributions': contributions,
                    }
                except Exception as _me:
                    print(f'[ML MSPC] 评分失败: {_me}')

            # L1：维持既有 IsolationForest ood_status 的兼容契约；三级应用域另行输出。
            # UNKNOWN 代表证据不足，绝不伪装成域内。
            applicability_domain = score_applicability_domain(
                np, self._applicability_domain, _mspc_input, self._mspc, _mspc_score)

            # B3h：对照模型只提供证据，不替换主模型。当前批次未知或历史批次不够时
            # 明确 unavailable；任何显著分歧都会由下游正式证据门降为 Conditional。
            batch_id = next((context.get(k) for k in ('production_batch_id', 'batch_id', '_production_batch_id', '_batch_id')
                             if context.get(k) is not None), None)
            hierarchical_comparator = {
                target: compare_batch_prediction(np, artifact, _mspc_input, batch_id, result['value'])
                for target, result in results.items()
                for artifact in [self._hierarchical_batch_models.get(target)]
            }
            hierarchical_disagreement = any(v.get('disagreement') for v in hierarchical_comparator.values())

            # ── G4: 认知 vs 偶然不确定性分解 ──────────────────────────
            # aleatoric = 数据自身不可消除的噪声，用分位数区间宽度估计
            # epistemic = 模型知识缺口，用 OOD 偏离程度估计
            aleatoric_uncertainty = None
            epistemic_uncertainty = None
            try:
                aleatoric_uncertainty, epistemic_uncertainty = decompose_uncertainty(
                    np, results, ood_score, ood_status)
            except Exception as _ue:
                print(f'[ML Uncertainty] 分解计算失败: {_ue}')

            # H5: fuse quality, authoritative application domain, interval
            # validity/width, hierarchical disagreement and hybrid evidence
            # before handing the result to the renderer/bridge.
            input_coverage = self.compute_input_coverage(context)
            uncertainty = evaluate_uncertainty(
                results,
                ood_status=ood_status,
                applicability_domain=applicability_domain,
                feature_alignment=feature_alignment,
                input_coverage=input_coverage,
                hierarchical_disagreement=hierarchical_disagreement,
                hierarchical_comparator=hierarchical_comparator,
                context=context,
            )

            return {
                'predictions': results,
                'ood_status': ood_status,
                'ood_score': ood_score,
                'aleatoric_uncertainty': aleatoric_uncertainty,  # G4: 偶然不确定性
                'epistemic_uncertainty': epistemic_uncertainty,  # G4: 认知不确定性
                'cluster_id': cluster_id_used,                  # ADV-4: 所属工况簇（None=未分群）
                'n_clusters': self._n_clusters,                 # ADV-4: 训练时的总簇数
                'mspc': mspc_result,                            # G1: MSPC T²/SPE + 贡献图（None=未拟合）
                'applicability_domain': applicability_domain,    # L1: SIMCA/杠杆/kNN 三重证据
                'hierarchical_comparator': hierarchical_comparator,
                'hierarchical_disagreement': hierarchical_disagreement,
                'recommendation_status_hint': uncertainty.get('decision'),
                'uncertainty': uncertainty,
                'uncertainty_decision': uncertainty.get('decision'),
                'abstain_reasons': uncertainty.get('reason_codes', []),
                'supplement_evidence': uncertainty.get('supplement_evidence', []),
                # P6-5: 灰箱退化语义——OOD 越界且有基线时，残差外推不可信，物理基线主导
                'baseline_dominant': bool(_baseline_active and ood_status == 'out_of_dist'),
                # V6.1 M9：特征契约对齐证据（缺失窗特征已中位数填充 → degraded=True）
                'feature_alignment': feature_alignment,
            }
        except Exception as e:
            print(f'[ML Predict] {e}')
            return None

    # ── 异步训练 ──────────────────────────────

    def _start_training_async(self, source: str, **kwargs):
        # 并发门：已在训练时不再 spawn 第二个 worker 线程，避免两线程同时改
        # self._models/_scaler/_progress 等共享态导致竞争、卡死或模型损坏。
        with self._lock:
            if self._status == self.STATUS_TRAINING:
                self._message = '已有训练进行中，本次追加样本将在下次训练时纳入'
                return
            self._status = self.STATUS_TRAINING  # 抢占状态，防止并发 spawn 竞态
        t = threading.Thread(target=self._train_worker, args=(source,), kwargs=kwargs, daemon=True)
        t.start()

    def _train_worker(self, source: str, file_path: str = None, training_run_id: str = None, schema_snapshot=None):
        with self._lock:
            self._status = self.STATUS_TRAINING
            self._progress = 0
            self._message = '准备训练数据…'

        try:
            if not self.check_ml_available():
                raise RuntimeError(f'ML 依赖未安装: {self._ml_modules.get("error", "")}')

            pd  = self._ml_modules['pd']
            np  = self._ml_modules['np']
            joblib = self._ml_modules['joblib']
            xgb = self._ml_modules['xgb']
            lgb = self._ml_modules.get('lgb')  # 可能为 None
            RandomForestRegressor = self._ml_modules.get('RandomForestRegressor')
            PLSRegression = self._ml_modules.get('PLSRegression')  # G1
            sp_stats = self._ml_modules.get('sp_stats')            # G1（MSPC 控制限，可选）
            StandardScaler = self._ml_modules['StandardScaler']
            KFold   = self._ml_modules.get('KFold')
            mae_fn  = self._ml_modules['mae']
            r2_fn   = self._ml_modules['r2']

            # 读取本次训练使用的算法
            schema = run_config(self._schema_override) if schema_snapshot is None else schema_snapshot
            _model_type = schema.get('model_type', 'xgboost')
            if _model_type == 'lightgbm' and lgb is None:
                print('[ML] LightGBM 未安装，降级为 XGBoost')
                _model_type = 'xgboost'
            if _model_type == 'random_forest' and RandomForestRegressor is None:
                print('[ML] RandomForestRegressor 未找到，降级为 XGBoost')
                _model_type = 'xgboost'
            if _model_type == 'pls' and PLSRegression is None:
                print('[ML] PLSRegression 未找到，降级为 XGBoost')
                _model_type = 'xgboost'
            GaussianProcessRegressor = self._ml_modules.get('GaussianProcessRegressor')
            # 修复既有潜在 NameError：三个 kernel 与 GPR 同源（sklearn.gaussian_process），原文件从未解包
            RBF = self._ml_modules.get('RBF')
            ConstantKernel = self._ml_modules.get('ConstantKernel')
            WhiteKernel = self._ml_modules.get('WhiteKernel')
            if _model_type == 'gaussian_process' and GaussianProcessRegressor is None:
                print('[ML] GaussianProcessRegressor 未找到，降级为 XGBoost')
                _model_type = 'xgboost'

            # ── 1. 加载数据 ──
            self._set_progress(5, '加载数据…')
            # P6-8：训练开始时对当前数据池做快照 SHA256（用于版本可复现性审计）
            import hashlib as _hashlib
            _pool_snapshot_list = sorted(self._data_pool, key=lambda s: s.get('_sid', 0))
            _pool_bytes = json.dumps(_pool_snapshot_list, sort_keys=True, ensure_ascii=False).encode('utf-8')
            _pool_sha256 = _hashlib.sha256(_pool_bytes).hexdigest()
            # 轻量化样本 ID 列表（_sid + _task_id），供快照文件记录，避免写入完整样本数据
            _snap_sample_ids = [{'_sid': s.get('_sid'), '_task_id': s.get('_task_id')}
                                 for s in self._data_pool]
            if source == 'excel' and file_path:
                df = self._load_excel(file_path, pd)
            else:
                df = self._pool_to_dataframe(pd, schema)

            if df is None or len(df) < 5:
                raise ValueError(f'有效样本不足（当前 {len(df) if df is not None else 0} 条，至少需要 5 条）')

            self._set_progress(15, f'已加载 {len(df)} 条样本，提取特征…')

            # ── 2. 特征 / 标签分离（支持动态 schema 覆盖）──
            # G0 行业包平台化：删除"未配置 schema 时静默回退针状焦专属硬编码列"的行为。
            #   · 已配置 schema.label_cols → 用配置列（平台主路径，set_schema 写入）
            #   · source=='excel' 且无 schema → 旧版固定 Excel 模板（针状焦专属）按模板契约列解析
            #   · 其余（数据池/历史归档且无 schema）→ 阻断，不静默猜测标签列（避免误用其它装置的列）
            # 容错：已配置 schema 但其列与本次数据完全不匹配（如用字段字典 schema 训练内置/导出模板 Excel，
            # 两套列名不同）→ 本次训练视为无 schema，回退自动检测，避免 0 特征/0 标签崩溃。
            _schema_fell_back = False   # 是否发生「Schema 与数据不匹配 → 回退自动检测」（供完成消息提示用户）
            if schema and source == 'excel':
                _sf = [c for c in (schema.get('feature_cols') or []) if c in df.columns]
                _sl = [c for c in (schema.get('label_cols') or []) if c in df.columns]
                if not _sf or not _sl:
                    print('[ML] 已配置的 Schema 与本次 Excel 列不匹配，本次训练回退自动检测（不改动已保存 Schema）')
                    schema = {}
                    _schema_fell_back = True
            if schema.get('label_cols'):
                label_cols = list(schema['label_cols'])
            elif source == 'excel':
                label_cols = [c for c in self.EXCEL_LABEL_COLS if c in df.columns]
            else:
                raise ValueError(
                    '未配置 Schema（特征/标签列）。请先在「ML 服务监控 → 指标角色配置」中'
                    '选择标签列（产品/中间产物质量指标）与特征列后再训练——本平台不再使用'
                    '任何装置专属的硬编码默认列，以免在非针状焦装置上误用针状焦字段。'
                )

            if schema.get('feature_cols'):
                feature_cols = list(schema['feature_cols'])
            else:
                # 仅 excel 固定模板路径会走到这里（数据池/归档无 schema 已在上方阻断）
                feature_cols = [c for c in df.columns if c not in label_cols and not c.startswith('_')]

            if not label_cols:
                raise ValueError('未找到任何标签列：本次数据的列与已配置的「指标 Schema」不匹配。'
                                 '若用内置或导出的训练模板，请到「ML 服务监控 → 高级分析 → 指标 Schema」点'
                                 '「恢复自动检测」清除手动 Schema 后重试；或改用与该 Schema 字段一致的数据。')
            if not feature_cols:
                raise ValueError('未找到任何特征列：本次数据的列与已配置的「指标 Schema」不匹配。'
                                 '若用内置或导出的训练模板，请到「ML 服务监控 → 高级分析 → 指标 Schema」点'
                                 '「恢复自动检测」清除手动 Schema 后重试；或改用与该 Schema 字段一致的数据。')

            # Count observations before imputation and without dropping absent configured columns.
            df = df.reindex(columns=list(dict.fromkeys(list(df.columns) + feature_cols + label_cols)))
            for column in feature_cols + label_cols:
                df[column] = pd.to_numeric(df[column], errors='coerce').replace([np.inf,-np.inf], np.nan)
            admitted, coverage_receipt = admit_observations(np, df[feature_cols].to_numpy(dtype=float), feature_cols)
            df = df.loc[admitted].reset_index(drop=True)
            if len(df)<5:
                raise ValueError(f'INSUFFICIENT_OBSERVED_ROWS: {coverage_receipt}')
            if not any(df[label].notna().sum()>=5 for label in label_cols):
                raise ValueError('INSUFFICIENT_OBSERVED_LABELS')
            # P2-T9: 提取样本权重（_sample_weight 列，以 _ 开头不会被当成特征）
            if '_sample_weight' in df.columns:
                sample_weights_raw = df['_sample_weight'].fillna(1.0).values.astype(np.float32)
            else:
                sample_weights_raw = None

            X_observed = df[feature_cols].to_numpy(dtype=np.float64, copy=True)
            X_raw = X_observed.copy()

            # ── 3. 中位数填充 + 标准化 ──
            self._set_progress(22, '计算中位数填充缺失值，标准化特征…')
            feature_medians = {}
            for i, col in enumerate(feature_cols):
                col_vals = X_raw[:, i]
                valid = col_vals[~np.isnan(col_vals)]
                median = float(np.median(valid)) if len(valid) > 0 else 0.0
                feature_medians[col] = median
                X_raw[np.isnan(X_raw[:, i]), i] = median

            scaler = StandardScaler()
            X_scaled = scaler.fit_transform(X_raw)
            # G1 MSPC：在 N 维基础特征（标准化、追加 _cluster_id 之前）上拟合，
            # 保证 T²/SPE 贡献可一一映射回 feature_cols。下方 P6-4 簇块会 reassign
            # X_scaled 为 N+1 维（hstack 新数组），_X_base_scaled 仍引用 N 维原矩阵。
            _X_base_scaled = X_scaled

            psi_ref_stats=observed_stats(np, X_observed, feature_cols)
            target_ref_stats=observed_stats(np, df[label_cols].to_numpy(dtype=float), label_cols)

            # XGBoost 基础超参（K-Means 簇子模型与逐目标全量模型共用，须在 K-Means 块之前定义）
            xgb_base_params = {
                'objective': 'reg:squarederror',
                'max_depth': 4, 'eta': 0.1,
                'subsample': 0.8, 'colsample_bytree': 0.8,
                'min_child_weight': 3, 'eval_metric': 'mae',
                'verbosity': 0, 'seed': 42,
            }

            # ── P6-2 单调性约束：按 feature_cols 顺序逐目标构造 monotone_constraints 元组 ──
            # ⚠ 契约不变量：元组下标 i ↔ feature_cols[i]，错序会"静默生效且方向全错"。
            #   故一律以本次 feature_cols 的真实顺序重建，绝不依赖任何外部顺序。
            #   mono_map = {feature_code: {target_field_code: 1|-1}}（主进程从 field_dictionary 装配）。
            mono_map = (schema.get('monotonic') or {}) if isinstance(schema, dict) else {}
            _mono_supported = _model_type in ('xgboost', 'lightgbm')  # rf/GP 不支持→忽略并在版本日志注明
            target_mono = {}          # target -> tuple(int)（仅含非零方向的目标才入表）
            target_mono_count = {}    # target -> 非零约束数
            for _t in label_cols:
                _tup = tuple(
                    (1 if mono_map.get(fc, {}).get(_t, 0) == 1
                     else -1 if mono_map.get(fc, {}).get(_t, 0) == -1
                     else 0)
                    for fc in feature_cols
                )
                _nz = sum(1 for v in _tup if v != 0)
                if _nz > 0:
                    target_mono[_t] = _tup
                    target_mono_count[_t] = _nz
            total_mono_constraints = sum(target_mono_count.values())

            # ── P6-3 超参轻量搜索：开关读取 + 结果容器（按目标填充，搜索关闭/不适用时保持为空）──
            hyperparam_search_enabled = bool(schema.get('hyperparam_search', True))
            chosen_hyperparams = {}    # target -> {max_depth/eta/min_child_weight/subsample/colsample_bytree}
            hyperparam_search_info = {}  # target -> {chosen, cv_mae, n_trials, elapsed_s}
            # V5.5 M1：验证策略。生产调用应优先指定批次或时间，不由引擎暗中猜测。
            validation_mode = schema.get('validation_mode', 'random_kfold')
            validation_group_field = schema.get('validation_group_field')
            validation_time_field = schema.get('validation_time_field')
            validation_folds = int(schema.get('validation_folds', 5) or 5)

            # ── P6-5 灰箱混合建模：物理基线配置 {target: {type, features}} ──
            # 启用的目标：先拟合基线，ML 改为拟合残差 y−baseline(X)，预测时再加回。
            baseline_specs = (schema.get('baselines') or {}) if isinstance(schema, dict) else {}
            target_baselines = {}      # target -> 已拟合基线字典（仅成功拟合的目标入表）

            # ── P6-4 K-Means 分群改造：簇子模型开关读取（默认 False）──
            # False（默认）：_cluster_id 作为序数特征加入全量模型（防小样本退化）
            # True：保留 ADV-4 旧版簇子模型路径（样本 >1500 时可人工开启）
            cluster_submodels_enabled = bool(schema.get('cluster_submodels_enabled', False))

            def _xgb_params_for(target):
                """返回某目标的 XGBoost 参数（P6-3 超参覆盖 + 按 feature_cols 对齐的单调约束元组）。"""
                p = dict(xgb_base_params)
                if target in chosen_hyperparams:
                    p.update(chosen_hyperparams[target])
                if target in target_mono:
                    p['monotone_constraints'] = target_mono[target]
                return p

            def _lgb_mono_for(target):
                """返回某目标的 LightGBM monotone_constraints 列表（无约束返回 None）。"""
                return list(target_mono[target]) if target in target_mono else None

            if total_mono_constraints > 0:
                print(f'[ML] P6-2 单调约束：{len(target_mono)} 个目标共 {total_mono_constraints} 项'
                      + ('' if _mono_supported else f'（当前算法 {_model_type} 不支持，将忽略）'))

            # ── 3.5 ADV-4: K-Means 工况分群（≥ KMEANS_MIN_SAMPLES 样本启用）──
            cluster_models_new = {}
            cluster_centers_new = None
            cluster_labels_arr = None
            n_clusters_new = 0
            cluster_sample_counts_new = []
            if len(df) >= self.KMEANS_MIN_SAMPLES:
                try:
                    centers=stable_centers(X_scaled,self.KMEANS_MIN_SAMPLES)
                    if not len(centers): raise ValueError('INSUFFICIENT_DISTINCT_CENTERS')
                    cluster_centers_new=centers.tolist()
                    cluster_labels_arr=np.argmin(((X_scaled[:,None,:]-centers[None,:,:])**2).sum(axis=2),axis=1)
                    best_k=n_clusters_new=len(centers)

                    # P6-4：簇子模型训练默认关闭（cluster_submodels_enabled=False）——
                    # cluster_sample_counts_new 仍对全部簇采集（/cluster_info 展示用），
                    # 但子模型训练循环体仅在显式开启时执行（样本 >1500 时可人工开启）。
                    if cluster_submodels_enabled:
                        self._set_progress(35, f'ADV-4 为 {best_k} 个工况簇分别训练子模型…')
                    else:
                        self._set_progress(35, f'P6-4 已识别 {best_k} 个工况簇，将作为序数特征加入全量模型…')
                    for c in range(best_k):
                        mask = cluster_labels_arr == c
                        n_c = int(mask.sum())
                        cluster_sample_counts_new.append(n_c)
                        if not cluster_submodels_enabled:
                            continue
                        if n_c < 10:
                            print(f'[ML] ADV-4 簇 {c} 样本量不足 ({n_c} < 10)，跳过子模型')
                            continue
                        X_c = X_scaled[mask]
                        cluster_models_new[c] = {}
                        for target in label_cols:
                            y_c = df[target].values.astype(np.float32)[mask]
                            valid_c = ~np.isnan(y_c)
                            if valid_c.sum() < 5:
                                continue
                            w_c = sample_weights_raw[mask][valid_c] if sample_weights_raw is not None else None
                            dm_c = xgb.DMatrix(X_c[valid_c], label=y_c[valid_c], weight=w_c)
                            # P6-2：簇子模型恒用 xgb，按目标施加单调约束（feature_cols 顺序对齐）
                            m_c = xgb.train(_xgb_params_for(target), dm_c, num_boost_round=60, verbose_eval=False)
                            cluster_models_new[c][target] = m_c
                            # Published with the rest of the generation, not written during fitting.

                    print(f'[ML] ADV-4 K-Means: {best_k} 簇，各簇样本量: {cluster_sample_counts_new}'
                          + ('（子模型已训练）' if cluster_submodels_enabled else '（子模型未训练，按 P6-4 走特征路径）'))
                except Exception as _e:
                    print(f'[ML] ADV-4 K-Means 分群失败，使用全局模型: {_e}')
                    cluster_models_new = {}
                    cluster_centers_new = None
                    cluster_labels_arr = None
                    n_clusters_new = 0
                    cluster_sample_counts_new = []

            # ── P6-4 默认路径（cluster_submodels_enabled=False）：_cluster_id 序数特征 ──
            # ⚠ 契约：必须在此处（K-Means 之后、section 4 训练 / OOD 训练之前）一次性追加，
            #   使训练矩阵 X_t（含 OOD fit）与 predict 侧 _append_cluster_feature() 维度严格一致。
            #   self._feature_cols（N 维）保持不变——scaler/PSI/drift/reverse_infer 均按
            #   self._feature_cols 寻址，_cluster_id 列不在其中，自动被各处忽略。
            cluster_feature_active = len(df)>=self.KMEANS_MIN_SAMPLES and not cluster_submodels_enabled
            if cluster_feature_active:
                X_scaled = encode_centers(X_scaled,cluster_centers_new,8)
                # target_mono 元组同步追加 0（_cluster_id 不参与单调约束，P6-2 契约：长度=特征维度）
                for _t in list(target_mono.keys()):
                    target_mono[_t] = target_mono[_t] + (0,)*8
                print(f'[ML] P6-4: _cluster_id 序数特征已加入（{n_clusters_new} 簇），'
                      f'训练特征维度 {len(feature_cols)} -> {X_scaled.shape[1]}')

            # ── 4. 逐目标训练（K-Fold CV 评估 + 全量最终模型 + 分位数模型）──
            models = {}
            q10_models = {}
            q90_models = {}
            calibration_residuals = {}
            conformal_method = {}    # target -> isolated_oof | unavailable
            interval_calibration = {}  # target -> M2 覆盖率与样本隔离证据
            cqr_calibration = {}
            cvar_calibration = {}
            model_card_evidence = {}  # K4: 仅保存 OOF/独立评估的脱敏图证据
            error_drift = {}         # W3-6：target -> ADWIN 误差漂移结论（OOF 残差按行序）
            metrics = {}
            gp_feature_importances = {}  # P6-7：GPR permutation importance，{target: {importances_mean, feature_cols}}
            n_targets = len(label_cols)

            # ── P6-6 链式多目标：开关 + 链序（按缺失率升序，少缺失先训）+ OOF 容器 ──
            # ⚠ 防泄漏铁律：链特征用的是前序目标的 out-of-fold CV 预测（折外预测），
            #   绝不能用 in-sample 预测——否则后续目标会"看到答案"，CV 指标虚高、上线崩盘。
            chained_targets_enabled = bool(schema.get('chained_targets', False))
            chain_cols_for = {}     # target -> [其实际使用的前序链特征目标名（仅成功训练的）]
            _chain_done = []        # 已成功训练的目标（链序），后续目标取其为链特征
            if chained_targets_enabled:
                _miss = {}
                for _t in label_cols:
                    _yv = df[_t].values.astype(np.float32)
                    _miss[_t] = float(np.isnan(_yv).mean())
                _train_order = list(label_cols)  # immutable configured order; never rank labels on holdout evidence
                print(f'[ML] P6-6 链式多目标已启用，链序（缺失率升序）= {_train_order}')
            else:
                _train_order = list(label_cols)

            # Nested stacking: outer validation IDs are never eligible for a predecessor fit.
            # Upstream surrogate fits use fixed budgets, not parameters chosen using outer labels.
            def _chain_split(rows):
                gv=df[validation_group_field].to_numpy()[rows] if validation_group_field in df else None
                tv=df[validation_time_field].to_numpy()[rows] if validation_time_field in df else None
                if len(rows)<5: return []
                splits,info=self._build_validation_splits(np,pd,KFold,len(rows),validation_mode,validation_folds,
                    group_values=gv,time_values=tv)
                return splits if info['available'] else []
            def _pred_in_fold(which,tr,vl,prior_tr,prior_vl):
                labels=np.full(len(df),np.nan)
                labels[tr]=df[which].to_numpy(dtype=float)[tr]
                part=prepare_fold(X_observed,labels,tr,vl,feature_cols,which,baseline_specs.get(which),
                    self.KMEANS_MIN_SAMPLES,8 if cluster_feature_active else 0,prior_tr,prior_vl)
                w=sample_weights_raw[tr] if sample_weights_raw is not None else None
                if _model_type=='xgboost':
                    par=dict(xgb_base_params)
                    if which in target_mono: par['monotone_constraints']=target_mono[which]
                    est=xgb.train(par,xgb.DMatrix(part.train_x,label=part.train_y,weight=w),
                                  num_boost_round=XGB_BOOST_ROUNDS,verbose_eval=False)
                    residual=est.predict(xgb.DMatrix(part.valid_x))
                else:
                    if _model_type=='random_forest':
                        est=RandomForestRegressor(n_estimators=100,max_depth=8,random_state=42,n_jobs=-1)
                    elif _model_type=='lightgbm':
                        est=lgb.LGBMRegressor(n_estimators=200,max_depth=4,learning_rate=.1,subsample=.8,
                            colsample_bytree=.8,monotone_constraints=_lgb_mono_for(which),random_state=42,verbose=-1)
                    elif _model_type=='pls':
                        est=PLSRegression(n_components=1)
                    elif _model_type=='gaussian_process':
                        est=GaussianProcessRegressor(kernel=ConstantKernel(1.)*RBF()+WhiteKernel(noise_level=.1),
                            normalize_y=True,random_state=42,n_restarts_optimizer=3)
                    else: raise EvidenceUnavailable('CHAIN_ESTIMATOR_UNSUPPORTED')
                    fit_kw={'sample_weight':w} if w is not None and _model_type in ('random_forest','lightgbm') else {}
                    est.fit(part.train_x,part.train_y,**fit_kw)
                    residual=np.asarray(est.predict(part.valid_x)).reshape(-1)
                return np.asarray(residual).reshape(-1)+part.valid_base
            _stack=ScopedChain(_train_order,{t:df[t].to_numpy(dtype=float) for t in _train_order},_chain_split,_pred_in_fold)
            def _fit_previous_in_partition(target,mask,tr,vl,previous):
                pos=np.flatnonzero(mask)
                return _stack.oof(previous,pos[tr]),_stack.matrix(previous,pos[tr],pos[vl])

            for i, target in enumerate(_train_order):
                y = df[target].values.astype(np.float32)
                valid_mask = np.isfinite(y)
                _previous=_train_order[:i] if chained_targets_enabled else []
                if _previous:
                    gr=np.flatnonzero(valid_mask)
                    _full_chain=_stack.oof(_previous,gr)
                    complete=np.isfinite(_full_chain).all(axis=1)
                    valid_mask[gr[~complete]]=False
                    if valid_mask.sum()<5: raise EvidenceUnavailable('CHAIN_INSUFFICIENT_OUT_OF_FOLD_SUPPORT:'+target)
                    _chain_fit_x=_full_chain[complete]
                n_valid = int(valid_mask.sum())
                if n_valid < 5:
                    continue

                X_t = X_scaled[valid_mask]
                y_t = y[valid_mask]
                # ── R51：折内/回退/搜索/全量必须用同一份样本权重 ────────────────
                # 此前只有最终全量 XGBoost 模型（和 K-Means 簇子模型）吃 `weight=`，
                # CV 折、holdout 回退与超参搜索一律不吃。后果不是"权重弱一点"，而是
                # **评估与校准描述的模型不是上线的那个模型**：`metrics.mae/r2`、OOF 残差、
                # Conformal/CQR 区间、H5 自适应裕度、误差漂移与模型卡证据全部来自
                # 未加权估计器。实测（V6.6 R51 归因，两段制程语料 200 条）：同一折、
                # 同一参数、同一数据，带权与不带权的验证折预测**平均相差 8.4–11.2**，
                # 最大 40.7，而标签跨度只有约 53——差的是估计器身份，不是数值噪声。
                # 口径：**只对"拟合"加权，不对"评分"与"conformal 分位数"加权**。
                # 前者是估计器身份问题（本条修的就是它）；后者一旦加权就变成另一套
                # 统计方法（加权 conformal 有独立的覆盖率论证），不在本条范围内，
                # 已另立任务，不得在这里顺手伪造。
                _w_all = sample_weights_raw[valid_mask] if sample_weights_raw is not None else None
                # R53：本目标有效行的样本年龄（相对池内最新样本的天数，不读墙上时钟）。
                # 分层覆盖率报告与分层评分共用这一份，年龄未知的行由 `time_window_group`
                # 归入显式未知窗，绝不并进"最近三个月"。
                _age_days_values = (df['_sample_age_days'].values[valid_mask]
                                    if '_sample_age_days' in df.columns
                                    else np.array([None] * n_valid, dtype=object))
                # 库不支持 sample_weight 的算法如实声明，不静默丢弃权重。
                _weight_supported = _model_type in ('xgboost', 'random_forest', 'lightgbm')
                _w_fit = _w_all if _weight_supported else None

                def _wslice(index):
                    """按行下标取权重子集；无权重或算法不支持时返回 None。"""
                    return None if _w_fit is None else _w_fit[index]
                # ── P6-6 链式多目标：追加前序目标的 OOF 预测列（防泄漏，列名 __chain_{target}）──
                # ⚠ 契约：追加顺序 = _chain_cols_used（chain_order 前缀，仅含已成功训练的前序目标），
                #   与预测/SHAP/反推侧 _chain_cols_for[target] 严格一致。
                _chain_cols_used = []
                # W3-6：OOF 累积器改为无条件分配——折外预测除链特征外，还供
                # Conformal 校准（有效覆盖保证）与 ADWIN 误差漂移检测使用
                _oof_this = np.full(n_valid, np.nan, dtype=np.float32)
                _oof_fold_ids = np.full(n_valid, -1, dtype=np.int32)
                _oof_baseline = np.full(n_valid, np.nan, dtype=np.float32)
                # B1c：不能用全量分位数模型给本行校准（会泄漏）；只接受折外 q10/q90。
                _oof_q10 = np.full(n_valid, np.nan, dtype=np.float32)
                _oof_q90 = np.full(n_valid, np.nan, dtype=np.float32)
                if chained_targets_enabled:
                    _chain_cols_used = list(_previous)
                    if _chain_cols_used:
                        X_t=np.column_stack((X_t,_chain_fit_x))
                        # P6-2 契约：单调约束元组追加 0（链特征不参与单调约束）
                        if target in target_mono:
                            target_mono[target] = target_mono[target] + (0,) * len(_chain_cols_used)
                    # （_oof_this 已在上方无条件分配）
                # ── P6-5 灰箱：若该目标配置物理基线，拟合基线 → 训练改为拟合残差 ──
                # _y_eval_t 保留真值（CV/holdout/conformal 用 ŷ=baseline+残差 对照真值）；
                # _base_t 为各样本基线值（无基线时全 0），y_t 改写为残差。
                _y_eval_t = y_t
                _base_t = np.zeros(n_valid, dtype=np.float32)
                if target in baseline_specs:
                    _bl = _baselines.fit_baseline(
                        np, baseline_specs[target], feature_cols, X_observed[valid_mask], y_t, target,
                    )
                    if _bl is None:
                        raise ValueError(f'H2 基线 {target} 未生成，拒绝静默切换为纯 ML')
                    target_baselines[target] = _bl
                    _base_t = _baselines.eval_baseline_batch(
                        np, _bl, feature_cols, X_raw[valid_mask],
                    ).astype(np.float32)
                    if not np.isfinite(_base_t).all():
                        raise ValueError(f'H2 基线 {target} 输出含非有限数值')
                    y_t = (y_t - _base_t).astype(np.float32)   # 残差成为训练目标
                # G1：PLS 成分数（CV 自动选 2~min(10, n/5, 特征数)）
                _pls_ncomp = 1 if _model_type == 'pls' else None
                self._set_progress(25 + int(55 * i / n_targets),
                                   f'[{_model_type}] 训练目标 [{i+1}/{n_targets}]: {target}（{n_valid} 样本）'
                                   + (f'，PLS 成分 {_pls_ncomp}' if _pls_ncomp else ''))
                # P6-7：小样本提示（n<150 且非 GPR 时建议切换算法）
                if n_valid < 150 and _model_type != 'gaussian_process':
                    print(f'[ML] P6-7 提示：目标 {target} 样本量 {n_valid} < 150，'
                          f'可考虑在指标角色配置中切换为 gaussian_process 算法以获得更好的小样本性能')

                # ── M1 验证切分（随机 / 批次分组 / 时间滚动）──
                # 注意：group/time 字段不在特征矩阵中，它们仅用于防泄漏的切分。
                _group_values = None
                _time_values = None
                if validation_mode in ('group_batch', 'time_rolling_batch') and validation_group_field:
                    if validation_group_field in df.columns:
                        _group_values = df[validation_group_field].values[valid_mask]
                if validation_mode in ('time_rolling', 'time_rolling_batch') and validation_time_field:
                    if validation_time_field in df.columns:
                        _time_values = df[validation_time_field].values[valid_mask]
                cv_splits, validation_info = self._build_validation_splits(
                    np, pd, KFold, n_valid, validation_mode, validation_folds,
                    group_values=_group_values, time_values=_time_values,
                )
                n_folds = len(cv_splits)
                if not validation_info['available']:
                    print(f'[ML] M1 验证不可用[{target}]：{validation_info["warning"]}')
                cv_maes, cv_r2s = [], []
                # V6.8 S3-c：时间滚动回测的逐点绝对误差（各验证折合并），供工程精度门取 P95
                cv_abs_errors = []
                # J33：训练集均值基线的逐折误差 / 逐折技能分 / 逐折折内标准差。
                cv_baseline_maes, cv_skill, cv_fold_stds = [], [], []
                cv_previous_maes, cv_previous_skills, cv_previous_model_maes = [], [], []
                # R55：本目标的提升轮数。XGBoost 路径由折内早停选出代表轮数（下方），
                # 其他算法没有"轮数"这个概念，保持不适用。
                _boost_rounds = XGB_BOOST_ROUNDS
                _boost_info = ({'status': 'fallback', 'selected': XGB_BOOST_ROUNDS,
                                'source': 'cv_fold_early_stopping_median',
                                'fold_best_iterations': [], 'reason': 'NO_CV_SPLITS',
                                'max_rounds': XGB_BOOST_ROUNDS}
                               if _model_type == 'xgboost' else
                               {'status': 'not_applicable', 'model_type': _model_type,
                                'reason': 'ALGORITHM_HAS_NO_BOOST_ROUNDS'})
                prepared_folds=[]
                if cv_splits:
                    _verified_splits=[]
                    for _tr,_vl in cv_splits:
                        _extra_train=_extra_valid=None
                        if _chain_cols_used:
                            _extra_train,_extra_valid=_fit_previous_in_partition(target,valid_mask,_tr,_vl,_chain_cols_used)
                            a_ok=np.isfinite(_extra_train).all(axis=1);b_ok=np.isfinite(_extra_valid).all(axis=1)
                            if a_ok.sum()<5 or b_ok.sum()<2: continue
                            _tr,_vl=_tr[a_ok],_vl[b_ok]
                            _extra_train,_extra_valid=_extra_train[a_ok],_extra_valid[b_ok]
                        _verified_splits.append((_tr,_vl))
                        prepared_folds.append(prepare_fold(X_observed[valid_mask],_y_eval_t,_tr,_vl,
                            feature_cols,target,baseline_specs.get(target),self.KMEANS_MIN_SAMPLES,
                            8 if cluster_feature_active else 0,_extra_train,_extra_valid))
                    cv_splits=_verified_splits; n_folds=len(cv_splits)
                    if _chain_cols_used and n_folds<2: raise EvidenceUnavailable('CHAIN_INSUFFICIENT_VALIDATION_FOLDS:'+target)
                    if _model_type=='pls':
                        _pls_ncomp=_select_pls_components(np,PLSRegression,KFold,mae_fn,X_t,y_t,prepared=prepared_folds)
                    # 超参搜索只接受 sklearn KFold 实例。非独立数据不得拿随机搜索 CV
                    # 替代 group/time 验证，以免搜索阶段重新引入泄漏。
                    kf = KFold(n_splits=n_folds, shuffle=True, random_state=42) if validation_mode == 'random_kfold' else None

                    # ── R55：先选代表轮数，再做超参搜索 ────────────────────────────
                    # 顺序有讲究：轮数用**基础参数**的折内早停选出（它只是个预算标量，
                    # 不产出任何对外指标），随后搜索、折内评估与全量拟合**全部在这个
                    # 轮数上**进行——候选超参因此是在"上线预算"下被比较的，符合 R54
                    # 定下的"评估对象必须就是上线对象"。反过来（先按 200 轮搜、再选轮数）
                    # 会选出"另一个估计器的最优超参"。
                    if _model_type == 'xgboost':
                        _boost_rounds, _boost_info = _select_boost_rounds(
                            np, xgb, _xgb_params_for(target), X_t, y_t, _wslice, cv_splits,target=target,prepared=prepared_folds)

                    # ── P6-3：超参轻量搜索（仅 xgboost，样本 > 50，hyperparam_search 默认开）──
                    if _model_type == 'xgboost' and hyperparam_search_enabled and n_valid > 50 and kf is not None:
                        try:
                            _ov, _best_mae, _n_eval, _elapsed = _search_xgb_hyperparams(
                                np, xgb, X_t, y_t, kf, mae_fn, xgb_base_params,
                                mono_constraints=target_mono.get(target),
                                n_trials=30, time_budget_s=60.0, seed=42, prepared=prepared_folds,
                                sample_weight=_w_fit,   # R51：搜索期与最终拟合同口径
                                num_boost_round=_boost_rounds,   # R54/R55：轮数也同口径
                            )
                            if _ov:
                                chosen_hyperparams[target] = _ov
                                hyperparam_search_info[target] = {
                                    'chosen': _ov, 'cv_mae': round(_best_mae, 4),
                                    'n_trials': _n_eval, 'elapsed_s': round(_elapsed, 1),
                                }
                                print(f'[ML] P6-3 超参搜索[{target}]: {_ov}'
                                      f'（CV-MAE={round(_best_mae, 4)}, {_n_eval} 组, {round(_elapsed, 1)}s）')
                        except Exception as _se:
                            print(f'[ML] P6-3 超参搜索[{target}]失败（跳过，使用默认参数）: {_se}')

                    for _fold_id, (tr_idx, vl_idx) in enumerate(cv_splits):
                        fold=prepared_folds[_fold_id]
                        # 朴素基线固定为该折训练集历史均值，绝不读取验证折标签。
                        _oof_baseline[vl_idx] = float(np.mean(_y_eval_t[tr_idx]))
                        if _model_type == 'xgboost':
                            # R51：折内训练集与最终全量模型同口径带权；验证折不带权
                            # （评分与 conformal 分位数保持无权，见上方口径说明）。
                            _dtr = xgb.DMatrix(fold.train_x, label=fold.train_y, weight=_wslice(tr_idx))
                            _dvl = xgb.DMatrix(fold.valid_x, label=fold.valid_y)
                            # P6-2：CV 折也施加约束，使 CV-R² 如实反映"约束 vs 数据"匹配度（验收依据）
                            # R54：**不早停、不传 evals**。早停会让折内模型的树数由验证折决定，
                            # 而上线模型是另一个树数：公布的 CV-MAE 于是系统性优于实际会上线的
                            # 那个模型（实测低信噪比语料 3–12%），且同一批验证折行又被当作校准集。
                            # R55：轮数改用 `_boost_rounds`（折内早停选出的代表轮数），**折与全量
                            # 同一个值**；这里仍然不早停、不传 evals——早停探针的活儿已经在上面
                            # 单独干完了，它的 booster 一个都没进这条评估路径。
                            _b = xgb.train(_xgb_params_for(target), _dtr,
                                           num_boost_round=_boost_rounds, verbose_eval=False)
                            _p = _b.predict(_dvl)
                            # B1c：CQR 所需的折外分位数预测。只在 XGBoost 路径可用；
                            # 其他模型继续使用既有绝对残差 conformal，绝不伪称 CQR。
                            # R55：分位数模型**不跟随** `_boost_rounds`——代表轮数是在平方误差
                            # 目标上早停选出来的，移植到 pinball loss 没有依据。折外与全量两侧
                            # 都用 `XGB_BOOST_ROUNDS`，两侧同口径，不产生证据/模型错配。
                            try:
                                _q_lo = xgb.train({**_xgb_params_for(target),
                                                    'objective': 'reg:quantileerror',
                                                    'quantile_alpha': 0.1,
                                                    'eval_metric': 'quantile'},
                                                 _dtr, num_boost_round=XGB_BOOST_ROUNDS, verbose_eval=False).predict(_dvl)
                                _q_hi = xgb.train({**_xgb_params_for(target),
                                                    'objective': 'reg:quantileerror',
                                                    'quantile_alpha': 0.9,
                                                    'eval_metric': 'quantile'},
                                                 _dtr, num_boost_round=XGB_BOOST_ROUNDS, verbose_eval=False).predict(_dvl)
                                _oof_q10[vl_idx] = _q_lo + fold.valid_base
                                _oof_q90[vl_idx] = _q_hi + fold.valid_base
                            except Exception as _qerr:
                                print(f'[ML] B1c OOF 分位数训练失败（{target}，回退既有 conformal）：{_qerr}')
                        elif _model_type == 'random_forest':
                            _b = RandomForestRegressor(n_estimators=100, max_depth=8, random_state=42, n_jobs=-1)
                            _b.fit(fold.train_x, fold.train_y, sample_weight=_wslice(tr_idx))
                            _p = _b.predict(fold.valid_x)
                        elif _model_type == 'lightgbm':
                            _b = lgb.LGBMRegressor(n_estimators=200, max_depth=4, learning_rate=0.1,
                                                    subsample=0.8, colsample_bytree=0.8, random_state=42, verbose=-1,
                                                    monotone_constraints=_lgb_mono_for(target))
                            _b.fit(fold.train_x, fold.train_y, sample_weight=_wslice(tr_idx))
                            _p = _b.predict(fold.valid_x)
                        elif _model_type == 'pls':
                            _k = min(_pls_ncomp or 2, max(1, len(tr_idx) - 1))
                            _b = PLSRegression(n_components=max(1, _k))
                            _b.fit(fold.train_x, fold.train_y)
                            _p = np.asarray(_b.predict(fold.valid_x)).ravel()
                        elif _model_type == 'gaussian_process':
                            # P6-7：GPR CV 折（n_restarts_optimizer=3 兼顾速度与精度）
                            _b = GaussianProcessRegressor(
                                kernel=ConstantKernel(1.0) * RBF(length_scale=1.0) + WhiteKernel(noise_level=0.1),
                                normalize_y=True, random_state=42, n_restarts_optimizer=3,
                            )
                            _b.fit(fold.train_x, fold.train_y)
                            _p = _b.predict(fold.valid_x)
                        else:
                            break
                        # P6-5：残差预测 + 基线 = 完整预测，对照真值算 CV 指标（无基线时 _base_t=0）
                        _p_full = _p + fold.valid_base
                        # P6-6：折外预测累积为本目标 OOF（供后续链目标作为防泄漏特征）
                        if _oof_this is not None:
                            _oof_this[vl_idx] = _p_full
                            _oof_fold_ids[vl_idx] = _fold_id
                        cv_maes.append(float(mae_fn(_y_eval_t[vl_idx], _p_full)))
                        cv_abs_errors.extend(np.abs(np.asarray(_y_eval_t[vl_idx], dtype=float) - np.asarray(_p_full, dtype=float)).tolist())
                        cv_r2s.append(float(r2_fn(_y_eval_t[vl_idx], _p_full)))
                        # V6.7 J33：R² 的隐含基线是**验证折自身均值**——那个基线偷看了答案。
                        # R55 白纸黑字写的是"不如直接取**训练集**均值"，那才是模型真能做到的基线。
                        # 同分布下两者几乎没差；跨生产批次留出时天差地别：留出折内 y 近乎常数
                        # （首客实测折内 σ=0.15 vs 整体 1.27），自身均值 MAE 只有 0.12，模型永远输，
                        # R² 因此打到 −580——那个数字不携带"模型有多差"的信息，只说明折内没有变化。
                        # 所以这里按 R55 原文的基线**另算一份技能分**，判据用它，R² 仅作展示。
                        _base_const = float(np.mean(_y_eval_t[tr_idx]))
                        _mae_base = float(mae_fn(_y_eval_t[vl_idx],
                                                 np.full_like(_y_eval_t[vl_idx], _base_const, dtype=float)))
                        cv_baseline_maes.append(_mae_base)
                        cv_fold_stds.append(float(np.std(_y_eval_t[vl_idx])))
                        cv_skill.append(float(1.0 - cv_maes[-1] / _mae_base) if _mae_base > 0 else None)
                        if validation_mode in ('time_rolling', 'time_rolling_batch') and _time_values is not None:
                            # 一步前值基准：每个时间点只使用严格更早的已观测标签；同一时间点
                            # 的样本互不泄漏。验证窗口内较早时点的实测值可作为后续一步预测的历史。
                            try:
                                _time_ns = np.asarray(pd.to_datetime(_time_values, errors='coerce', utc=True).astype('int64'))
                                _history = [(int(_time_ns[idx]), float(_y_eval_t[idx]), int(idx)) for idx in tr_idx]
                                _validation_order = sorted((int(idx) for idx in vl_idx), key=lambda idx: (_time_ns[idx], idx))
                                _prev_abs_errors = []
                                _paired_model_abs_errors = []
                                _cursor = 0
                                while _cursor < len(_validation_order):
                                    _current_time = int(_time_ns[_validation_order[_cursor]])
                                    _end_cursor = _cursor + 1
                                    while _end_cursor < len(_validation_order) and int(_time_ns[_validation_order[_end_cursor]]) == _current_time:
                                        _end_cursor += 1
                                    _same_time = _validation_order[_cursor:_end_cursor]
                                    _prior = [item for item in _history if item[0] < _current_time]
                                    if _prior:
                                        _last_value = max(_prior, key=lambda item: (item[0], item[2]))[1]
                                        for _idx in _same_time:
                                            _prev_abs_errors.append(abs(float(_y_eval_t[_idx]) - _last_value))
                                            _paired_model_abs_errors.append(abs(float(_y_eval_t[_idx]) - float(_oof_this[_idx])))
                                    _history.extend((_current_time, float(_y_eval_t[_idx]), int(_idx)) for _idx in _same_time)
                                    _cursor = _end_cursor
                                if _prev_abs_errors:
                                    _prev_mae = float(np.mean(_prev_abs_errors))
                                    _paired_model_mae = float(np.mean(_paired_model_abs_errors))
                                    cv_previous_maes.append(_prev_mae)
                                    cv_previous_model_maes.append(_paired_model_mae)
                                    cv_previous_skills.append(float(1.0 - _paired_model_mae / _prev_mae) if _prev_mae > 0 else None)
                                else:
                                    cv_previous_maes.append(None)
                                    cv_previous_model_maes.append(None)
                                    cv_previous_skills.append(None)
                            except Exception as _previous_error:
                                print(f'[ML] 上一值基准计算失败[{target}]：{_previous_error}')
                                cv_previous_maes.append(None)
                                cv_previous_model_maes.append(None)
                                cv_previous_skills.append(None)
                    if cv_maes:
                        metrics[target] = {
                            'mae': round(float(np.mean(cv_maes)), 4),
                            # V6.8 S3-c：验证折合并后的绝对误差 P95。化验方法重复性 r 是「两次测量差的 95% 界」，
                            # 工程精度门拿同口径的 P95 去比，而不是更宽松的平均误差。样本不足 20 条按缺失（None）。
                            'abs_error_p95': (round(float(np.percentile(cv_abs_errors, 95)), 6) if len(cv_abs_errors) >= 20 else None),
                            'abs_error_n': len(cv_abs_errors),
                            'mae_std': round(float(np.std(cv_maes)), 4),
                            'r2':  round(float(np.mean(cv_r2s)), 4),
                            'r2_std': round(float(np.std(cv_r2s)), 4),
                            'samples': n_valid, 'cv_folds': n_folds,
                            'model_type': _model_type,
                            'validation_mode': validation_mode,
                            'validation_available': True,
                            'preprocessing_fit':'training_partition_only',
                            'search_metric_optimism':'SELECTION_USES_REPORTED_FOLDS' if (target in hyperparam_search_info or _model_type in ('pls','xgboost')) else None,
                            'fold_baselines':[fold.baseline for fold in prepared_folds],
                            # J33：**逐折**公布，不只给均值。折间差异本身就是"外推可靠性"的信息：
                            # 首客实测三折技能分 0.01 / 0.83 / 0.46 —— 模型在见过的工况内很准，
                            # 跨到没见过的苛刻度时几乎退化成"背训练集平均数"。均值会把这件事抹平。
                            'baseline': {
                                'kind': 'train_mean',
                                'note': '常数预测：永远输出训练折的标签均值。R55 验收口径里的那个基线。',
                                'mae_per_fold': [round(v, 6) for v in cv_baseline_maes],
                                'mae': round(float(np.mean(cv_baseline_maes)), 6) if cv_baseline_maes else None,
                            },
                            'skill_score_per_fold': [None if v is None else round(v, 6) for v in cv_skill],
                            'skill_score': (round(float(np.mean([v for v in cv_skill if v is not None])), 6)
                                            if any(v is not None for v in cv_skill) else None),
                            'previous_value_baseline': {
                                'kind': 'previous_observed_value',
                                'forecast_horizon': 'one_step_ahead',
                                'available': any(v is not None for v in cv_previous_maes),
                                'mae_per_fold': [None if v is None else round(v, 6) for v in cv_previous_maes],
                                'mae': (round(float(np.mean([v for v in cv_previous_maes if v is not None])), 6)
                                        if any(v is not None for v in cv_previous_maes) else None),
                                'model_mae_per_fold': [None if v is None else round(v, 6) for v in cv_previous_model_maes],
                                'skill_score_per_fold': [None if v is None else round(v, 6) for v in cv_previous_skills],
                                'skill_score': (round(float(np.mean([v for v in cv_previous_skills if v is not None])), 6)
                                                if any(v is not None for v in cv_previous_skills) else None),
                            },
                            # 折内标签离散度：R² 的分母就是它。远小于整体 σ 时 R² 不可解释，
                            # 看的人据此才知道那个负号是"模型差"还是"这一折没有变化"。
                            # 有几折其实没赢基线。均值会把这件事抹平：首客实测三折
                            # 技能分 -0.011 / 0.963 / 0.032，均值 0.328 放行，但两折几乎无价值、
                            # 一折还是负的。判据目前取均值（负责人裁定），这个字段保证它不被埋掉。
                            'skill_negative_folds': int(sum(1 for v in cv_skill if v is not None and v <= 0)),
                            'fold_label_std': [round(v, 6) for v in cv_fold_stds],
                            'label_std': round(float(np.std(_y_eval_t)), 6),
                            # 分组验证的证据强度：有效分组数太少时，跨组评估统计上本就无力。
                            'validation_groups': validation_info.get('groups'),
                        }
                # 结构化验证不可用时，仍允许训练最终模型，但不能把一次普通 holdout
                # 当作 group/time 验证结果。用户必须显式修正字段或选择 random_kfold。
                if target not in metrics and not validation_info['available']:
                    metrics[target] = {
                        'mae': None, 'mae_std': None, 'r2': None, 'r2_std': None,
                        'samples': n_valid, 'cv_folds': 0, 'model_type': _model_type,
                        'validation_mode': validation_mode, 'validation_available': False,
                        'validation_warning': validation_info['warning'],
                    }
                # R56：这里原有一段 `if target not in metrics:` 的 holdout 回退（取末尾 20%
                # 作验证集跑一次，写成 `validation_mode:'holdout', validation_available:True`）。
                # 它被**退役删除**，两个理由都是实测得来的：
                #   ① **不可达**。`available` 只由 `_build_validation_splits` 末尾的
                #      `bool(splits)` 置真，所以 available=True ⇒ splits 非空 ⇒ 每折无条件
                #      追加 cv_maes ⇒ 上面第一个分支已填上 metrics；available=False 则由
                #      紧邻的第二个分支填上。两边夹死，第三个分支永远进不去。
                #      实测 26 组配置（n=5…120 跨 <10 边界、五种算法、random_kfold /
                #      group_batch / time_rolling 的字段缺失与不可解析变体），**无一产出**
                #      `validation_mode:'holdout'`。
                #   ② **即使接进来也不该要**。上一个分支的注释已经定了调子：结构化验证
                #      不可用时仍允许训练最终模型，**但不能把一次普通 holdout 当作
                #      group/time 验证结果**。而那段回退做的恰恰就是这件事——还会把
                #      `validation_available` 写成 True。接进链等于制造虚假的工业验证证据。
                # 能力由 TC66-R56-NO-SILENT-HOLDOUT-FALLBACK 守：验证不可用时必须如实报
                # available=False + 原因文本，不得出现 `validation_mode:'holdout'`。

                # R51：把“拟合到底吃没吃权重”写进证据本身，不靠读代码推断。
                # PLS / GPR 在 sklearn 里没有 sample_weight 形参，权重对它们“拟合与全量”
                # 两边都不生效（因此不会产生证据/模型错配），但也不得静默丢掉——如实声明。
                _weight_info = {
                    'fit_weighted': bool(_w_fit is not None),
                    'metric_weighted': False,
                    'scope': ('cv_folds+hyperparam_search+final'
                              if _w_fit is not None else 'none'),
                    'source': '_sample_weight = P2-T9 采纳权重 × R47 时间衰减',
                    # R53：`metric_weighted=false` 保持不变，但它的含义必须写成人话，
                    # 不能让读者自己从字段名去猜（裁定原文：含义须在报告与 UI 上写成人话）。
                    'metric_weighted_meaning': (
                        '评分与区间校准都不加权：mae/r2 与覆盖率描述的是**历史混合分布**上的'
                        '平均表现，不是"最近这批制程"的表现。想看近期表现请读分时间窗的'
                        '分层报告（metrics.windowed_metrics 与 interval_calibration.time_windows），'
                        '那里每个时间窗各自独立统计。'),
                    'recent_view': 'metrics.windowed_metrics + interval_calibration.time_windows',
                    'weighted_conformal_rejected': (
                        '不采用 weighted conformal：它要求权重是似然比 dP_test/dP_train，'
                        '而时间衰减 exp(-λd) 是启发式、不是任何两个分布的似然比；硬套会把'
                        '精确有限样本保证换成依赖无法验证的漂移假设的近似。'),
                }
                if not _weight_supported:
                    _weight_info['reason'] = 'ALGORITHM_DOES_NOT_SUPPORT_SAMPLE_WEIGHT'
                    if _w_all is not None and float(np.max(_w_all) - np.min(_w_all)) > 0.0:
                        print(f'[ML] R51 {_model_type} 不支持 sample_weight：{target} 的采纳/时间衰减'
                              f'权重未参与拟合（已在 metrics.sample_weighting 声明，拟合与评估仍同口径）')
                if isinstance(metrics.get(target), dict):
                    metrics[target]['sample_weighting'] = _weight_info
                    # R55：把"轮数从哪来、乐观在哪"写进证据本身（成例同上，不靠读代码推断）。
                    metrics[target]['boost_rounds'] = _boost_info
                    # R55 验收口径（与选型无关的独立判据）：模型必须打败均值基线。
                    # R² ≤ 0 意味着它比"永远预测训练集均值"还差——这种模型不该上线。
                    # 判据只在这里计算与公布；**阻断在注册/晋级路径**
                    # （`model-registry-service.verifyRun`），因为那才是"上线"这个动作。
                    _acc_r2 = metrics[target].get('r2')
                    _acc_skill = metrics[target].get('skill_score')
                    # V6.7 J33：判据换成"对训练集均值的技能分 > 0"。
                    # 这不是放宽，是**回到 R55 白纸黑字的那个基线**——原实现用 R²，
                    # 而 R² 的隐含基线是验证折自身均值（偷看答案的先知），
                    # 跨批次留出时它强得离谱，模型永远输，判据因此失去鉴别力。
                    _acc_ok = isinstance(_acc_skill, (int, float)) and math.isfinite(float(_acc_skill)) \
                        and float(_acc_skill) > 0.0
                    metrics[target]['acceptance'] = {
                        'criterion': 'beats_mean_baseline',
                        'rule': 'skill_score_vs_train_mean > 0',
                        'skill_score': _acc_skill,
                        'skill_score_per_fold': metrics[target].get('skill_score_per_fold'),
                        'skill_negative_folds': metrics[target].get('skill_negative_folds'),
                        # R² 保留公布，但**不再作判据**：它的基线不是 R55 说的那个。
                        'r2': _acc_r2,
                        'r2_baseline': 'validation_fold_self_mean',
                        'validation_mode': validation_mode,
                        'validation_groups': validation_info.get('groups'),
                        'passed': bool(_acc_ok),
                        'blocking': True,
                        'reason_code': (None if _acc_ok else
                                        ('MODEL_ACCEPTANCE_SKILL_UNAVAILABLE' if _acc_skill is None
                                         else 'MODEL_LOSES_TO_MEAN_BASELINE')),
                        'note': ('判据 = 对训练集均值基线的技能分（1 - MAE_模型 / MAE_基线）> 0，'
                                 '即必须真的比“永远输出训练集平均数”更准。'
                                 'R2 同时公布但不作判据：它的分母是验证折自身方差，'
                                 '折内近乎常数时会打到极负，那反映的是该折没有变化，不是模型差。'
                                 '逐折技能分差异（skill_score_per_fold）才是外推可靠性的信息；'
                                 '轮数选对了不等于模型可用，低信噪比语料上技能分也可能只是略正'),
                    }
                    if not _acc_ok:
                        print(f'[ML] R55/J33 验收口径未通过[{target}]：技能分={_acc_skill}（要求 > 0，'
                              f'即必须胜过训练集均值基线；同折 R2={_acc_r2} 仅供参考），'
                              '该模型不得注册/晋级上线')

                # ── 全量最终主模型 ──
                if _model_type == 'xgboost':
                    # P2-T9: 样本权重分层（有效掩码下的权重子集）；R51 起 _w_all 在
                    # 目标循环开头统一取得，折内/回退/搜索与本处共用同一份。
                    dtrain_all = xgb.DMatrix(X_t, label=y_t, weight=_w_fit)
                    # P6-2：持久化的全量主模型施加单调约束（预测路径以此为准）
                    # R55：全量模型用**折内早停选出的同一个代表轮数**，且**不早停、不传 evals**
                    # ——上线模型永远不看任何验证行，泄漏面只有"轮数这一个标量"。
                    # 只给 CV 早停而这里仍固定 200 轮，就是 R54 已定案的"估计器不同一"。
                    booster = xgb.train(_xgb_params_for(target), dtrain_all, num_boost_round=_boost_rounds, verbose_eval=False)
                    # 分位数模型（仅 XGBoost 支持 quantileerror）——同施约束保持区间单调一致
                    for q_alpha, q_label, q_dict in [(0.1, 'q10', q10_models), (0.9, 'q90', q90_models)]:
                        try:
                            q_params = {**_xgb_params_for(target), 'objective': 'reg:quantileerror',
                                        'quantile_alpha': q_alpha, 'eval_metric': 'quantile'}
                            q_dict[target] = xgb.train(q_params, dtrain_all, num_boost_round=XGB_BOOST_ROUNDS, verbose_eval=False)
                        except Exception as qe:
                            print(f'[ML] 分位数模型跳过 ({q_label}/{target}): {qe}')
                    # Conformal calibration
                    cal_n = max(3, int(n_valid * 0.2))
                    d_cal = xgb.DMatrix(X_t[-cal_n:])
                    p_cal = booster.predict(d_cal)
                elif _model_type == 'random_forest':
                    booster = RandomForestRegressor(n_estimators=200, max_depth=8, random_state=42, n_jobs=-1)
                    booster.fit(X_t, y_t, sample_weight=_w_fit)   # R51：与折内同口径
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = booster.predict(X_t[-cal_n:])
                elif _model_type == 'pls':
                    # G1：全量 PLS 主模型（成分数 CV 选定，≤样本-1）
                    _k = min(_pls_ncomp or 2, max(1, n_valid - 1))
                    booster = PLSRegression(n_components=max(1, _k))
                    booster.fit(X_t, y_t)
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = np.asarray(booster.predict(X_t[-cal_n:])).ravel()
                elif _model_type == 'gaussian_process':
                    # P6-7：全量 GPR 主模型（n_restarts_optimizer=5 更充分优化核超参）
                    booster = GaussianProcessRegressor(
                        kernel=ConstantKernel(1.0) * RBF(length_scale=1.0) + WhiteKernel(noise_level=0.1),
                        normalize_y=True, random_state=42, n_restarts_optimizer=5,
                    )
                    booster.fit(X_t, y_t)
                    # GPR σ 直接生成预测区间，无需分位数子模型（q10/q90_models 保持空）
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = booster.predict(X_t[-cal_n:])
                    # P6-7：permutation importance 替代 SHAP（GPR 不支持 TreeSHAP）
                    try:
                        from sklearn.inspection import permutation_importance as _pi_fn
                        _pi_result = _pi_fn(booster, X_t, y_t, n_repeats=5, random_state=42)
                        gp_feature_importances[target] = {
                            'importances_mean': _pi_result.importances_mean.tolist(),
                            'feature_cols': list(feature_cols),
                        }
                    except Exception as _pie:
                        print(f'[ML] P6-7 GPR permutation importance 计算失败（{target}）: {_pie}')
                else:  # lightgbm
                    booster = lgb.LGBMRegressor(n_estimators=200, max_depth=4, learning_rate=0.1,
                                                subsample=0.8, colsample_bytree=0.8, random_state=42, verbose=-1,
                                                monotone_constraints=_lgb_mono_for(target))
                    booster.fit(X_t, y_t, sample_weight=_w_fit)   # R51：与折内同口径
                    cal_n = max(3, int(n_valid * 0.2))
                    p_cal = booster.predict(X_t[-cal_n:])

                models[target] = booster
                # ── M2 Conformal 校准与评估隔离 ──
                # 旧逻辑将所有 OOF 残差同时用于校准和“覆盖率”叙述，仍会让同一观察
                # 同时参与阈值选择与评估。现在明确保留一个 OOF 折作为校准集，另一个
                # 互斥 OOF 折作为评估集；time_rolling 只以最后未来窗口评估，避免未来
                # 残差反向校准过去。低样本时宁可不可用，也不再 in-sample 回退。
                _oof_m = ~np.isnan(_oof_this)
                _valid_fold_ids = sorted({int(v) for v in _oof_fold_ids[_oof_m] if int(v) >= 0})
                _nominal = 0.90
                _min_calibration_n = 9
                _min_evaluation_n = 10
                _calibration_fold = None
                _calibration_mask = np.zeros(n_valid, dtype=bool)
                _evaluation_mask = np.zeros(n_valid, dtype=bool)
                if len(_valid_fold_ids) >= 2:
                    if validation_mode in ('time_rolling', 'time_rolling_batch'):
                        # 最后一个窗口是严格未来评估；其前一个窗口用于校准。
                        _calibration_fold = _valid_fold_ids[-2]
                        _calibration_mask = _oof_fold_ids == _calibration_fold
                        _evaluation_mask = _oof_fold_ids == _valid_fold_ids[-1]
                    else:
                        _calibration_fold = _valid_fold_ids[0]
                        _calibration_mask = _oof_fold_ids == _calibration_fold
                        _evaluation_mask = _oof_m & (~_calibration_mask)
                _calibration_mask &= _oof_m
                _evaluation_mask &= _oof_m
                _calibration_n = int(_calibration_mask.sum())
                # ── R53：分层评分（最近 3 / 6 / 12 个月的 MAE / R²）────────────────
                # 只在**折外预测**上算，与 CV 指标同一批预测、同一个不加权口径，
                # 区别只在"取哪些行"。累计窗（嵌套）在这里是允许的：它们是描述性统计、
                # 不承载覆盖率保证；承载保证的那半边（conformal）用的是互斥窗，
                # 两者的区别写在 basis / guarantee 字段里，不留给读者猜。
                try:
                    _wm_windows = []
                    _wm_mask0 = _evaluation_mask & np.isfinite(_oof_this) & np.isfinite(_y_eval_t)
                    _ages_f = np.array([np.nan if a is None else float(a)
                                        for a in _age_days_values], dtype=np.float64)
                    for _wlabel, _wmax in (('RECENT_3M', TIME_WINDOW_EDGES_DAYS[0]),
                                           ('RECENT_6M', TIME_WINDOW_EDGES_DAYS[1]),
                                           ('RECENT_12M', TIME_WINDOW_EDGES_DAYS[2]),
                                           ('ALL', None)):
                        _wmask = _wm_mask0.copy()
                        if _wmax is not None:
                            _wmask &= np.isfinite(_ages_f) & (_ages_f < float(_wmax))
                        _wn = int(_wmask.sum())
                        # R² 在 n<2 时没有定义；不足即如实报 None，不拿全局数字顶替。
                        _wm_windows.append({
                            'window': _wlabel,
                            'max_age_days': _wmax,
                            'n': _wn,
                            'mae': (round(float(mae_fn(_y_eval_t[_wmask], _oof_this[_wmask])), 4)
                                    if _wn >= 1 else None),
                            'r2': (round(float(r2_fn(_y_eval_t[_wmask], _oof_this[_wmask])), 4)
                                   if _wn >= 2 else None),
                            'status': 'available' if _wn >= 2 else 'insufficient_samples',
                        })
                    _windowed_metrics_payload = {
                        'contract': 'windowed_metrics.v1',
                        'basis': 'oof_evaluation_rows',
                        'windows_are_cumulative': True,
                        'guarantee': 'DESCRIPTIVE_ONLY',
                        'weighted': False,
                        'age_reference': 'newest_sample_in_pool',
                        'age_unknown_n': int((_wm_mask0 & ~np.isfinite(_ages_f)).sum()),
                        'windows': _wm_windows,
                        'declaration': ('分层评分只是把同一批折外预测按样本新旧切开各算一次，'
                                        '仍然不加权；累计窗互相包含，只作描述性对比，'
                                        '不承载覆盖率保证。时间未知的样本不计入任何近期窗。'),
                    }
                except Exception as _wme:
                    _windowed_metrics_payload = {
                        'contract': 'windowed_metrics.v1', 'status': 'unavailable',
                        'reason': f'WINDOWED_METRICS_BUILD_FAILED: {_wme}',
                    }
                    print(f'[ML] R53 分层评分构建失败（{target}，不阻断训练）: {_wme}')
                if isinstance(metrics.get(target), dict):
                    metrics[target]['windowed_metrics'] = _windowed_metrics_payload
                _evaluation_n = int(_evaluation_mask.sum())
                _base_interval = {
                    'method': 'conformal_abs_residual',
                    'nominal_coverage': _nominal,
                    'empirical_coverage': None,
                    'calibration_n': _calibration_n,
                    'evaluation_n': _evaluation_n,
                    'split_mode': validation_mode,
                    'calibration_fold': _calibration_fold,
                    'calibrated': False,
                    'status': 'unavailable',
                }
                if (_calibration_n >= _min_calibration_n and
                        _evaluation_n >= _min_evaluation_n):
                    _cqr_cal_mask = _calibration_mask & np.isfinite(_oof_q10) & np.isfinite(_oof_q90)
                    _cqr_eval_mask = _evaluation_mask & np.isfinite(_oof_q10) & np.isfinite(_oof_q90)
                    if (_model_type == 'xgboost' and int(_cqr_cal_mask.sum()) >= _min_calibration_n
                            and int(_cqr_eval_mask.sum()) >= _min_evaluation_n):
                        # A3s 的窗级 regime_index 随训练样本进入数据池；缺失时仅声明全局保证。
                        _regime_values = (df['regime_index'].values[valid_mask]
                                          if 'regime_index' in df.columns else np.array([None] * n_valid, dtype=object))
                        _cal = build_mondrian_calibration(
                            _y_eval_t[_cqr_cal_mask], _oof_q10[_cqr_cal_mask], _oof_q90[_cqr_cal_mask],
                            _regime_values[_cqr_cal_mask], coverage=_nominal,
                            min_group_n=_min_calibration_n,
                        )
                        _covers = []
                        for _y, _lo, _hi, _group in zip(
                                _y_eval_t[_cqr_eval_mask], _oof_q10[_cqr_eval_mask],
                                _oof_q90[_cqr_eval_mask], _regime_values[_cqr_eval_mask]):
                            _margin, _source = select_margin(_cal, _group)
                            if _margin is not None:
                                _low, _high = min(float(_lo), float(_hi)) - _margin, max(float(_lo), float(_hi)) + _margin
                                _covers.append(_low <= float(_y) <= _high)
                        _empirical = float(np.mean(_covers)) if _covers else None
                        _cal['empirical_coverage'] = round(_empirical, 4) if _empirical is not None else None
                        _cal['calibration_n'] = int(_cqr_cal_mask.sum())
                        _cal['evaluation_n'] = int(_cqr_eval_mask.sum())
                        _cal['split_mode'] = validation_mode
                        _cal['calibration_fold'] = _calibration_fold
                        _cal['calibrated'] = _cal.get('global_margin') is not None
                        _cal['status'] = 'available' if _cal['calibrated'] else 'unavailable'
                        # R53：同一份校准集、同一个 Mondrian 函数，换一条**时间窗**分组轴，
                        # 得到"最近这段时间覆盖得怎么样"。区间生成仍走工况分组，这里是
                        # 只读报告（purpose=REPORT_ONLY），不改变任何部署行为。
                        try:
                            _cal_win = np.array([time_window_group(a) for a in _age_days_values],
                                                dtype=object)
                            _cal['time_windows'] = build_time_window_coverage_report(
                                _y_eval_t[_cqr_cal_mask], _oof_q10[_cqr_cal_mask], _oof_q90[_cqr_cal_mask],
                                _cal_win[_cqr_cal_mask],
                                _y_eval_t[_cqr_eval_mask], _oof_q10[_cqr_eval_mask], _oof_q90[_cqr_eval_mask],
                                _cal_win[_cqr_eval_mask],
                                coverage=_nominal, min_group_n=_min_calibration_n,
                            )
                        except Exception as _twe:
                            _cal['time_windows'] = {
                                'contract': 'windowed_coverage_report.v1',
                                'status': 'unavailable',
                                'reason': f'TIME_WINDOW_REPORT_BUILD_FAILED: {_twe}',
                            }
                            print(f'[ML] R53 时间窗覆盖率报告构建失败（{target}，不阻断训练）: {_twe}')
                        cqr_calibration[target] = _cal
                        calibration_residuals[target] = []
                        conformal_method[target] = 'cqr_mondrian_oof'
                        interval_calibration[target] = _cal
                    else:
                        _cal_residuals = sorted(float(abs(a - b)) for a, b in zip(
                            _y_eval_t[_calibration_mask], _oof_this[_calibration_mask]))
                        _margin_idx = min(int(math.ceil((_calibration_n + 1) * _nominal)), _calibration_n) - 1
                        _margin = float(_cal_residuals[_margin_idx])
                        _eval_residuals = np.abs(_y_eval_t[_evaluation_mask] - _oof_this[_evaluation_mask])
                        _empirical = float(np.mean(_eval_residuals <= _margin))
                        calibration_residuals[target] = _cal_residuals
                        conformal_method[target] = 'isolated_oof'
                        interval_calibration[target] = {
                            **_base_interval,
                            'empirical_coverage': round(_empirical, 4),
                            'margin': round(_margin, 8),
                            'calibrated': True,
                            'status': 'available',
                        }
                    # 误差漂移沿实际验证时间/行序检测；与区间评估集合分离，不能反过来
                    # 改变当前校准阈值。
                    try:
                        error_drift[target] = detect_error_drift(
                            [float(abs(a - b)) for a, b in zip(_y_eval_t[_oof_m], _oof_this[_oof_m])])
                    except Exception as _de:
                        print(f'[ML] W3-6 误差漂移检测失败（{target}，不阻断训练）: {_de}')
                else:
                    calibration_residuals[target] = []
                    conformal_method[target] = 'unavailable'
                    _base_interval['warning'] = (
                        f'校准/评估样本不足（校准 {_calibration_n}，评估 {_evaluation_n}；'
                        f'最低各 {_min_calibration_n}），未生成 Conformal 区间'
                    )
                    interval_calibration[target] = _base_interval

                # H5: keep a separate OOF absolute-residual calibration index
                # for process/product/condition/cycle/time selection. Sparse
                # groups remain unavailable instead of being presented as a
                # subgroup coverage guarantee.
                try:
                    # Use only the calibration partition (evaluation OOF remains unseen).
                    # Adaptive axes choose scores of the same family; do not widen twice.
                    _is_cqr=target in cqr_calibration
                    _mask=_cqr_cal_mask if _is_cqr else _calibration_mask
                    _ys=_y_eval_t[_mask]
                    if _is_cqr:
                        _lo=np.minimum(_oof_q10[_mask],_oof_q90[_mask])
                        _hi=np.maximum(_oof_q10[_mask],_oof_q90[_mask])
                        _scores=np.maximum(np.maximum(_lo-_ys,_ys-_hi),0.)
                    else:
                        _scores=np.abs(_ys-_oof_this[_mask])
                    _adaptive_rows=df.loc[valid_mask].iloc[np.where(_mask)[0]].to_dict(orient='records')
                    _adaptive=build_adaptive_calibration(_scores,np.zeros(len(_scores)),_adaptive_rows,
                        nominal_coverage=_nominal,min_group_n=_min_calibration_n,process_code=self._process_code)
                    _adaptive['method']='adaptive_cqr_oof' if _is_cqr else 'adaptive_abs_residual_oof'
                    _used_eval=(_cqr_eval_mask if _is_cqr else _evaluation_mask)
                    _covered=[]
                    for _pos in np.where(_used_eval)[0]:
                        _row=df.loc[valid_mask].iloc[_pos].to_dict()
                        _at=calibrate_interval(float(_oof_this[_pos]),
                            float(_oof_q10[_pos]) if _is_cqr else None,float(_oof_q90[_pos]) if _is_cqr else None,
                            _adaptive,context=_row,process_code=self._process_code)
                        if _at.get('status')=='available':
                            _covered.append(_at['lower']<=_y_eval_t[_pos]<=_at['upper'])
                    interval_calibration[target]['empirical_coverage']=float(np.mean(_covered)) if _covered else None
                    interval_calibration[target]['evaluation_n']=len(_covered)
                    _interval_payload = interval_calibration.get(target)
                    if isinstance(_interval_payload, dict):
                        _interval_payload['adaptive'] = _adaptive
                        _interval_payload['adaptive_status'] = _adaptive.get('status')
                        _interval_payload['adaptive_scope_axes'] = list(_adaptive.get('scope_axes') or [])
                except Exception as _adaptive_error:
                    _interval_payload = interval_calibration.get(target)
                    if isinstance(_interval_payload, dict):
                        _interval_payload['adaptive'] = {
                            'contract': 'adaptive_uq.v1', 'status': 'unavailable',
                            'reason': 'ADAPTIVE_CALIBRATION_BUILD_FAILED',
                        }
                    print(f'[ML] H5 adaptive UQ calibration build failed; existing interval retained: {_adaptive_error}')

                # K4：模型卡仅消费独立评估折的真实 OOF 预测。点位无样本 ID、无原始特征。
                _regime_values = (df['regime_index'].values[valid_mask]
                                  if 'regime_index' in df.columns else np.array([None] * n_valid, dtype=object))
                _card_lo = np.full(n_valid, np.nan, dtype=np.float32)
                _card_hi = np.full(n_valid, np.nan, dtype=np.float32)
                _interval = interval_calibration.get(target, {})
                if _interval.get('status') == 'available':
                    if conformal_method.get(target) == 'cqr_mondrian_oof':
                        _cal = cqr_calibration.get(target, {})
                        for _idx in np.flatnonzero(_evaluation_mask & np.isfinite(_oof_q10) & np.isfinite(_oof_q90)):
                            _margin, _source = select_margin(_cal, _regime_values[_idx])
                            if _margin is not None:
                                _card_lo[_idx] = min(float(_oof_q10[_idx]), float(_oof_q90[_idx])) - _margin
                                _card_hi[_idx] = max(float(_oof_q10[_idx]), float(_oof_q90[_idx])) + _margin
                    elif isinstance(_interval.get('margin'), (int, float)):
                        _margin = float(_interval['margin'])
                        _card_lo[_evaluation_mask] = _oof_this[_evaluation_mask] - _margin
                        _card_hi[_evaluation_mask] = _oof_this[_evaluation_mask] + _margin
                # Reuse exactly the production margin selection for model-card held-out bands.
                if _interval.get('status')=='available':
                    _cqr=target in cqr_calibration
                    for j in np.flatnonzero(_evaluation_mask):
                        if not np.isfinite(_oof_this[j]): continue
                        if _cqr and (not np.isfinite(_oof_q10[j]) or not np.isfinite(_oof_q90[j])): continue
                        deployed=calibrate_interval(float(_oof_this[j]),float(_oof_q10[j]) if _cqr else None,
                            float(_oof_q90[j]) if _cqr else None,_interval.get('adaptive') or {},
                            context=df.loc[valid_mask].iloc[j].to_dict(),process_code=self._process_code)
                        _card_lo[j]=deployed.get('lower') if deployed.get('status')=='available' else np.nan
                        _card_hi[j]=deployed.get('upper') if deployed.get('status')=='available' else np.nan
                # C1r：只用 OOF 校准折，把残差按 q10-q90 半宽标准化后取双尾 5% 均值。
                # 缺分位预测、退化区间或样本不足时只登记不可用，绝不以训练内残差伪造 CVaR。
                _cvar_mask = (_calibration_mask & np.isfinite(_oof_q10) & np.isfinite(_oof_q90)
                              & np.isfinite(_oof_this))
                _cvar_width = np.abs(_oof_q90 - _oof_q10) / 2.0
                _cvar_mask &= _cvar_width > 1e-8
                _cvar_n = int(_cvar_mask.sum())
                if _cvar_n >= 20:
                    _std_residuals = ((_y_eval_t[_cvar_mask] - _oof_this[_cvar_mask])
                                      / _cvar_width[_cvar_mask])
                    _std_residuals = np.sort(_std_residuals[np.isfinite(_std_residuals)])
                    _tail_n = max(1, int(math.ceil(0.05 * len(_std_residuals))))
                    if len(_std_residuals) >= 20:
                        cvar_calibration[target] = {
                            'status': 'available', 'tail_probability': 0.05,
                            'calibration_n': int(len(_std_residuals)),
                            'split_mode': validation_mode, 'calibration_fold': _calibration_fold,
                            'lower_tail_factor': round(float(np.mean(_std_residuals[:_tail_n])), 8),
                            'upper_tail_factor': round(float(np.mean(_std_residuals[-_tail_n:])), 8),
                        }
                    else:
                        cvar_calibration[target] = {'status': 'unavailable', 'reason': '有效 OOF 尾部校准样本不足 20'}
                else:
                    cvar_calibration[target] = {
                        'status': 'unavailable', 'calibration_n': _cvar_n,
                        'reason': '缺少有效 OOF q10/q90 尾部校准证据（至少 20 条）',
                    }

                model_card_evidence[target] = build_model_card_evidence(
                    np, X_t, _y_eval_t, _oof_this, _oof_baseline, _evaluation_mask,
                    interval_low=_card_lo, interval_high=_card_hi, regimes=_regime_values)

                # ── P6-6 链式：固化本目标 OOF（完整空间）+ 登记链特征列，供后续目标使用 ──
                if chained_targets_enabled:
                    chain_cols_for[target] = _chain_cols_used
                    _chain_done.append(target)

            if not models:
                raise ValueError('所有目标训练失败，请检查数据质量')

            # ── P6-2 专家校验闸：数据隐含单调方向 vs 专家约束方向冲突告警 ──
            # 约束错了比没有约束更糟——若数据强烈表现为相反方向，必须显式告警让专家复核。
            monotonic_warnings = []
            try:
                _GATE_RHO = 0.3      # Spearman 强度阈值（弱于此不告警，避免噪声误报）
                _GATE_MIN_N = 20     # 样本下限（小样本秩相关不稳，不告警）
                for _t, _tup in target_mono.items():
                    if _t not in models:
                        continue
                    _yv = df[_t].values.astype(np.float32)
                    _vm = ~np.isnan(_yv)
                    if int(_vm.sum()) < _GATE_MIN_N:
                        continue
                    _yvalid = _yv[_vm]
                    for _fi, _dir in enumerate(_tup):
                        if _dir == 0:
                            continue
                        _rho, _n = _spearman_rho(np, X_scaled[_vm, _fi], _yvalid)
                        # 数据方向与约束方向显著相反（rho 与 dir 异号且强度达阈值）
                        if _n >= _GATE_MIN_N and abs(_rho) >= _GATE_RHO and (_rho > 0) != (_dir > 0):
                            _arrow = '正向' if _dir > 0 else '负向'
                            monotonic_warnings.append(
                                f'约束[{feature_cols[_fi]} → {_t} {_arrow}]与数据表现冲突'
                                f'（Spearman={round(_rho, 2)}，方向相反），请复核工艺知识或数据质量'
                            )
            except Exception as _ge:
                print(f'[ML] P6-2 单调约束校验闸异常（跳过）: {_ge}')
            for _w in monotonic_warnings:
                print(f'[ML] ⚠ P6-2 {_w}')

            # ── 4.5 训练 OOD 异常检测器 (IsolationForest) ──
            self._set_progress(85, '训练 OOD 异常检测器…')
            ood_detector = None
            try:
                IsolationForest = self._ml_modules.get('IsolationForest')
                if IsolationForest is not None:
                    ood_detector = IsolationForest(
                        n_estimators=100,
                        contamination=0.05,
                        random_state=42,
                        n_jobs=-1,
                    )
                    ood_detector.fit(X_scaled)
            except Exception as ood_err:
                print(f'[ML] OOD 检测器训练失败（跳过）: {ood_err}')
                ood_detector = None

            # ── 4.6 G1 MSPC：在 N 维基础特征上拟合 PCA T²/SPE 控制限（model_type 无关）──
            self._set_progress(87, '拟合 MSPC 多变量控制限…')
            mspc_model = _mspc_fit(np, _X_base_scaled, var_keep=0.90, sp_stats=sp_stats)
            if mspc_model is not None:
                mspc_model['feature_cols'] = list(feature_cols)  # 贡献图变量名映射
                print(f'[ML] G1 MSPC 已拟合：{mspc_model["n_components"]} 主成分'
                      f'（解释 {mspc_model["var_explained"]*100:.0f}% 方差）')

            # L1：与 SIMCA 相同的基础特征空间，拟合 Williams 杠杆与 kNN 距离边界。
            applicability_domain = fit_applicability_domain(np, _X_base_scaled, mspc_model)
            if applicability_domain is not None:
                print(f'[ML] L1 应用域已拟合：SIMCA + h>3p/n + kNN（n={applicability_domain["n_samples"]}）')

            # B3h：批次字段必须随训练样本真实到达，绝不从行号或任务号猜测。
            batch_field = next((c for c in ('production_batch_id', 'batch_id', '_production_batch_id', '_batch_id')
                                if c in df.columns), None)
            hierarchical_batch_models = {}
            batch_values = df[batch_field].tolist() if batch_field else None
            for target in models:
                y_all = df[target].values.astype(np.float64)
                valid = ~np.isnan(y_all)
                artifact = fit_batch_comparator(
                    np, _X_base_scaled[valid], y_all[valid],
                    ([batch_values[i] for i, ok in enumerate(valid) if ok] if batch_values is not None else None))
                artifact['batch_field'] = batch_field
                hierarchical_batch_models[target] = artifact

            # ── 5. 持久化 ──
            self._set_progress(88, '保存模型文件…')
            # V6.8 H10：版本目录占位检查必须在**任何**落盘之前——同一 training_run_id 重复训练是调用方
            # 的身份碰撞，拒绝训练（不覆盖旧版本、也不顶掉「最近一次训练」入口），而不是静默覆盖。
            _version_id = self._assert_version_slot_free(training_run_id)
            for target, b in models.items():
                joblib.dump(b, self.MODEL_FILE_PREFIX + target + '.pkl')
            for target, b in q10_models.items():
                joblib.dump(b, self.MODEL_FILE_PREFIX + target + '_q10.pkl')
            for target, b in q90_models.items():
                joblib.dump(b, self.MODEL_FILE_PREFIX + target + '_q90.pkl')
            joblib.dump(scaler, self.SCALER_FILE)
            if ood_detector is not None:
                try:
                    joblib.dump(ood_detector, self.OOD_DETECTOR_FILE)
                except Exception as e:
                    print(f'[ML] OOD 检测器保存失败: {e}')

            _valid_r2 = [m.get('r2') for m in metrics.values() if isinstance(m.get('r2'), (int, float))]
            avg_r2 = round(sum(_valid_r2) / len(_valid_r2), 4) if _valid_r2 else None
            meta = {
                'feature_cols': feature_cols,
                'target_cols': list(models.keys()),
                'metrics': metrics,
                'sample_count': len(df),
                # V6.8 H10：训练时数据池规模。按版本预测时「样本支持度」取它，而不是当前（会继续增长的）数据池，
                # 否则同一版本的预测会随之后入池的样本而变。
                'support_sample_count': len(self._data_pool),
                'trained_at': _now_iso(),
                'training_run_id': training_run_id,
                'feature_medians': feature_medians,
                'prediction_contract': MODEL_CONTRACT,
                'config_revision': schema.get('config_revision'),
                'training_coverage': coverage_receipt,
                'psi_ref_stats': psi_ref_stats,
                'target_ref_stats': target_ref_stats,
                'feature_gains': feature_gain_weights(feature_cols, models, gp_feature_importances),
                'calibration_residuals': calibration_residuals,
                'conformal_method': conformal_method,
                'interval_calibration': interval_calibration,  # V5.5 M2
                'cqr_calibration': cqr_calibration,            # B1c：含 A3s regime_index 分组的 OOF CQR 证据
                'cvar_calibration': cvar_calibration,          # C1r：OOF 标准化尾部残差因子
                'model_card_evidence': model_card_evidence,    # K4：脱敏评估工件
                'error_drift': error_drift,             # W3-6
                'model_type': _model_type,
                # V6.1 M9：本次训练依据的特征契约（调用方经 setSchema 声明优先；
                # 未声明用内置镜像当前版本兜底——声明与镜像同版本时哈希必然一致）。
                'window_feature_schema': schema.get('window_feature_schema')
                    or {'version': _WF_SCHEMA_VERSION, 'hash': _WF_SCHEMA_HASH},
                # ADV-4: 簇信息（可选，无分群时 null）
                'kmeans_info': {
                    'n_clusters': n_clusters_new,
                    'cluster_centers': cluster_centers_new,
                    'cluster_sample_counts': cluster_sample_counts_new,
                    'cluster_feature_active': cluster_feature_active,
                    'encoding':'pca_sorted_one_hot' if cluster_feature_active else None,
                    'width':8 if cluster_feature_active else 0,
                } if cluster_centers_new is not None or cluster_feature_active else None,
                # P6-4: 簇子模型开关状态（独立于 kmeans_info，分群失败时仍需恢复该开关）
                'cluster_submodels_enabled': cluster_submodels_enabled,
                # P6-2：单调约束信息（无约束时 null）
                'monotonic_info': {
                    'total_constraints': total_mono_constraints,
                    'constrained_targets': target_mono_count,      # {target: 非零约束数}
                    'supported': _mono_supported,
                    'ignored_model_type': (None if _mono_supported else _model_type),
                    'warnings': monotonic_warnings,
                } if total_mono_constraints > 0 else None,
                # P6-3：超参轻量搜索（开关状态 + 各目标最优超参覆盖 + 搜索过程信息）
                'hyperparam_search_enabled': hyperparam_search_enabled,
                'chosen_params': chosen_hyperparams,
                'hyperparam_search_info': hyperparam_search_info,
                # G1：MSPC 多变量控制限（载荷/特征值/T²/SPE 限，无则 null）
                'mspc_info': mspc_model,
                # L1：仅本地模型工件中的标准化参考坐标，不回传到推理响应。
                'applicability_domain': applicability_domain,
                'hierarchical_batch_models': hierarchical_batch_models,
                'hierarchical_batch_field': batch_field,
                # P6-5：灰箱物理基线（系数/形式可审计，无则空 dict）
                'baselines': target_baselines,
                # H2：模型工件明确记录组合契约；没有基线时不伪装成灰箱模型。
                'hybrid_model': ({
                    'contract': 'hybrid_model.v1',
                    'formula': 'approved_mechanism_baseline + learned_residual',
                    'baseline_targets': sorted(target_baselines.keys()),
                    'residual_targets': sorted(models.keys()),
                    'ood_policy': 'OUT_OF_DOMAIN => BASELINE_ONLY; missing_or_unknown_baseline => BLOCKED',
                    'feature_schema': schema.get('window_feature_schema'),
                } if target_baselines else None),
                # P6-7：GPR permutation importance（GPR 算法时各目标特征重要性，其余算法为空 dict）
                'gp_feature_importances': gp_feature_importances,
                # P6-6：链式多目标（链序 + 各目标使用的前序链特征列），未启用时 None
                'chained_info': ({
                    'enabled': True,
                    'chain_order': list(_chain_done),
                    'chain_cols_for': {t: list(chain_cols_for.get(t, [])) for t in _chain_done},
                } if chained_targets_enabled and _chain_done else None),
            }
            # R33：模型元数据同样原子落盘（临时名 + rename），避免进程被杀时留下
            # 半个 model_meta.json 顶着正式名。清单在本 worker 收尾处统一重签。
            atomic_write_json(self.META_FILE, meta, indent=2)

            # V6.8 H10：把本次训练产物发布到不可覆盖的版本目录（自带清单，发布前已自校验）。
            # 上面写在工艺目录里的那一份仍是「最近一次训练」的兼容入口（旧调用方不带版本时用它）。
            _version_dir = None
            if _version_id is not None:
                _version_dir = self._publish_version_dir(
                    _version_id, list(models.keys()), ood_detector is not None,
                    n_clusters_new if cluster_models_new else 0, cluster_models_new,
                    set(q10_models.keys()), set(q90_models.keys()))

            # ── 6. 更新内存状态 + 版本日志 ──
            with self._lock:
                self._models       = models
                self._q10_models   = q10_models
                self._q90_models   = q90_models
                self._scaler       = scaler
                self._feature_cols = feature_cols
                self._target_cols  = list(models.keys())
                self._last_metrics = metrics
                self._feature_medians     = feature_medians
                self._target_ref_stats = target_ref_stats
                self._feature_gains = meta['feature_gains']
                self._training_coverage = coverage_receipt
                self._training_ref_stats  = psi_ref_stats
                self._calibration_residuals = calibration_residuals
                self._conformal_method = conformal_method
                self._interval_calibration = interval_calibration
                self._cqr_calibration = cqr_calibration
                self._cvar_calibration = cvar_calibration
                self._model_card_evidence = model_card_evidence
                self._error_drift = error_drift             # W3-6
                self._model_type = _model_type
                self._window_feature_schema = meta.get('window_feature_schema')  # V6.1 M9
                self._loaded_training_run_id = training_run_id           # V6.8 H10
                self._support_sample_count = meta.get('support_sample_count')
                if ood_detector is not None:
                    self._ood_detector = ood_detector
                self._mspc = mspc_model  # G1：MSPC 控制限（None=未拟合）
                self._applicability_domain = applicability_domain
                self._hierarchical_batch_models = hierarchical_batch_models
                self._hierarchical_batch_field = batch_field
                self._baselines = target_baselines  # P6-5：灰箱物理基线
                # ADV-4: 更新簇状态
                if cluster_centers_new is not None:
                    self._cluster_centers = cluster_centers_new
                    self._cluster_models = cluster_models_new
                    self._n_clusters = n_clusters_new
                    self._cluster_sample_counts = cluster_sample_counts_new
                else:
                    self._cluster_centers = None
                    self._cluster_models = {}
                    self._n_clusters = 0
                    self._cluster_sample_counts = []
                # P6-4: 更新分群特征/子模型开关状态
                self._cluster_feature_active = cluster_feature_active
                self._cluster_submodels_enabled = cluster_submodels_enabled
                self._gp_feature_importances = gp_feature_importances  # P6-7：GPR permutation importance
                # P6-6：链式多目标状态（预测/SHAP/反推按此链序与列定义推断）
                if chained_targets_enabled and _chain_done:
                    self._chained_enabled = True
                    self._chain_order = list(_chain_done)
                    self._chain_cols_for = {t: list(chain_cols_for.get(t, [])) for t in _chain_done}
                else:
                    self._chained_enabled = False
                    self._chain_order = []
                    self._chain_cols_for = {}
                self._status   = self.STATUS_DONE
                self._progress = 100
                _valid_r2_std = [m.get('r2_std') for m in metrics.values()
                                  if isinstance(m.get('r2_std'), (int, float))]
                _r2_text = ('CV-R²不可用（验证字段/样本需修正）' if avg_r2 is None
                            else f'CV-R²={avg_r2}（±{round(sum(_valid_r2_std)/len(_valid_r2_std), 3) if _valid_r2_std else 0.0}）')
                self._message  = (f'[{_model_type}] 训练完成，{len(models)} 个目标，{_r2_text}'
                                  + (f'，{n_clusters_new} 个工况簇' if n_clusters_new > 0 else ''))
                # P6-2：训练消息附加单调约束生效情况
                if total_mono_constraints > 0:
                    if _mono_supported:
                        self._message += f'，单调约束 {total_mono_constraints} 项'
                        if monotonic_warnings:
                            self._message += f'（⚠{len(monotonic_warnings)} 项与数据冲突）'
                    else:
                        self._message += f'，单调约束 {total_mono_constraints} 项（当前算法 {_model_type} 不支持，已忽略）'
                # P6-3：训练消息附加超参搜索生效情况
                if chosen_hyperparams:
                    self._message += f'，{len(chosen_hyperparams)} 个目标超参已优化'
                # P6-6：训练消息附加链式多目标生效情况
                if chained_targets_enabled and _chain_done:
                    self._message += f'，链式多目标（链序 {len(_chain_done)} 项）'
                # 提示用户：已配置的 Schema 与本数据列不匹配，本次按数据自动检测训练（Schema 未改动）
                if _schema_fell_back:
                    self._message += '（⚠ 已配置的「指标 Schema」与本数据列不匹配，本次已按数据列自动检测训练；如需改用该 Schema，请用与其字段一致的数据）'
                _vid = len(self._version_log) + 1
                version_entry = {
                    'version_id': _vid,
                    'trained_at': _now_iso(),
                    'source': source,
                    'sample_count': len(df),
                    'target_count': len(models),
                    'avg_r2': avg_r2,
                    'model_type': _model_type,
                    'n_clusters': n_clusters_new,  # ADV-4
                    'cluster_feature_active': cluster_feature_active,  # P6-4
                    # P6-2：单调约束（生效项数 / 涉及目标数 / 冲突告警 / 是否因算法不支持被忽略）
                    'monotonic_constraints': total_mono_constraints,
                    'monotonic_targets': len(target_mono_count),
                    'monotonic_warnings': monotonic_warnings,
                    'monotonic_ignored': (not _mono_supported) and total_mono_constraints > 0,
                    # P6-3：超参轻量搜索（开关状态 + 各目标最优超参覆盖）
                    'hyperparam_search_enabled': hyperparam_search_enabled,
                    'chosen_params': chosen_hyperparams,
                    # P6-8：数据池哈希（可复现性审计）
                    'pool_sha256': _pool_sha256,
                    # G1：MSPC 主成分数（无则 0）
                    'mspc_components': (mspc_model['n_components'] if mspc_model else 0),
                    # P6-5：启用灰箱基线的目标数 + 各目标基线类型（可审计）
                    'baseline_targets': len(target_baselines),
                    'baselines': {t: {'type': b.get('type'), 'features': b.get('features', [])} for t, b in target_baselines.items()},
                    # P6-6：链式多目标（链序，未启用时空）
                    'chained_targets': bool(chained_targets_enabled and _chain_done),
                    'chain_order': list(_chain_done) if (chained_targets_enabled and _chain_done) else [],
                    'validation_mode': validation_mode,
                    'interval_calibration': interval_calibration,
                    # M2：由主进程发起的训练作业必须有不可伪造的关联键；无键的既有训练仍保持兼容。
                    'training_run_id': training_run_id,
                    # V6.7 J36：**训练产物清单回传**。模型注册要求收据能指向具体工件
                    # （snapshot_path / model_meta / scaler / models 全部绝对路径）并可复核，
                    # 可这些路径**只有侧车知道**，此前从没回传过 ⇒ 主进程永远拼不出注册要的证据，
                    # M6 在所有入口都不可达。路径在这里随版本条目一起公布，
                    # 与 `training_run_id` 同条记录，主进程据此把两者对上，不必猜也不必自己拼路径。
                    #
                    # V6.8 H10：有版本目录时，工件路径指向**版本目录内**的绝对路径（不可覆盖，
                    # 之后再训练也不会改写它们）；没有 training_run_id 的旧调用方仍指向工艺目录里
                    # 的「最近一次训练」入口。
                    'artifacts': {
                        'snapshot_path': os.path.join(self.VERSION_SNAPSHOTS_DIR, f'{_vid}.json'),
                        'model_meta': os.path.join(_version_dir, 'model_meta.json') if _version_dir else self.META_FILE,
                        'scaler': os.path.join(_version_dir, 'feature_scaler.pkl') if _version_dir else self.SCALER_FILE,
                        'models': [
                            (os.path.join(_version_dir, f'xgb_model_{t}.pkl') if _version_dir else f'{self.MODEL_FILE_PREFIX}{t}.pkl')
                            for t in sorted(models.keys())
                        ],
                    },
                    'version_dir': _version_dir,
                }
                self._version_log.append(version_entry)
                if len(self._version_log) > 20:
                    self._version_log = self._version_log[-20:]
                # 持久化训练版本历史：ML 服务重启后不再丢失（仿 _save_data_pool）
                self._save_version_log()
                # P6-8：写训练集版本快照文件（轻量化，只含 ID/哈希/特征列/标签列/超参）
                try:
                    os.makedirs(self.VERSION_SNAPSHOTS_DIR, exist_ok=True)
                    _snap = {
                        'version_id': _vid,
                        'trained_at': version_entry['trained_at'],
                        'source': source,
                        'pool_sha256': _pool_sha256,
                        'sample_count': len(df),
                        'sample_ids': _snap_sample_ids,
                        'feature_cols': list(feature_cols),
                        'label_cols': list(label_cols),
                        'chosen_params': chosen_hyperparams,
                        'schema': {k: v for k, v in (schema or {}).items()
                                   if k in ('model_type', 'hyperparam_search',
                                            'cluster_submodels_enabled', 'chained_targets',
                                            'validation_mode', 'validation_group_field',
                                            'validation_time_field', 'validation_folds')},
                        'chain_order': list(_chain_done) if (chained_targets_enabled and _chain_done) else [],
                    }
                    _snap_path = os.path.join(self.VERSION_SNAPSHOTS_DIR, f'{_vid}.json')
                    atomic_write_json(_snap_path, _snap, indent=2)
                    # M2：仅报告已经由本次 worker 实际写入的文件路径；不构造 model_version。
                    _artifact_paths = {
                        'model_meta': os.path.join(_version_dir, 'model_meta.json') if _version_dir else self.META_FILE,
                        'scaler': os.path.join(_version_dir, 'feature_scaler.pkl') if _version_dir else self.SCALER_FILE,
                        'ood_detector': ((os.path.join(_version_dir, 'ood_detector.pkl') if _version_dir else self.OOD_DETECTOR_FILE)
                                         if ood_detector is not None else None),
                        'models': [
                            (os.path.join(_version_dir, f'xgb_model_{target}.pkl') if _version_dir else self.MODEL_FILE_PREFIX + target + '.pkl')
                            for target in models.keys()
                        ],
                    }
                    version_entry['snapshot_path'] = _snap_path
                    version_entry['artifact_paths'] = _artifact_paths
                    # version_log 已在上方写盘；制品路径是在快照成功落盘后才可作为收据发布，故二次落盘。
                    self._save_version_log()
                except Exception as _se:
                    print(f'[ML] P6-8 写快照文件失败（不影响训练）: {_se}')

            # 五.6 修复：数据池持久化不得只限 json_samples 源。
            # excel / 种子文件等源训练时 _data_pool 已在加载阶段被填充（见 _load_excel 末尾
            # self._data_pool.extend(pool_records)），但此前仅 json_samples 落盘，导致 excel/种子
            # 训练后一旦重启 ML 服务，data_pool.json 缺失 → sample_count=0 → 工况分群/机理发现/
            # 主动采样等"按样本量解锁"的功能被误锁（用户现象：训练当时解锁、重启后又锁）。
            # 改为无条件持久化当前内存数据池（写盘幂等，内容恒为本次训练实际使用的样本）。
            self._save_data_pool()
            # S2：训练产生的全部可持久化工件（含 JSON 版本快照）必须以同目录
            # 哈希清单原子发布；下次预热不会加载清单外或被篡改的 pickle。
            # V6.8 H10：必须与 data_pool.json 的「原子写盘 + 重签」互斥（_artifact_lock，同 _persist_json_artifact）。
            # 状态在此之前已置为完成，调用方一旦立刻提交下一次训练，其 add_samples 的写池 / 重签会与这里的
            # 重签并发：Windows 下 os.replace 撞上读句柄报 WinError 5，或 os.walk 撞见对方的清单临时文件报「路径不在白名单」。
            with self._artifact_lock:
                write_trust_manifest(self._model_dir)

            print(f'[ML] 训练完成: {list(models.keys())} 样本={len(df)} CV-R²={avg_r2}')

        except Exception as e:
            print(f'[ML Training] 失败: {e}')
            traceback.print_exc()
            with self._lock:
                self._status  = self.STATUS_FAILED
                self._message = f'训练失败: {e}'

    # ── Excel 加载 ────────────────────────────

    def _parse_excel_df(self, file_path: str, pd):
        """
        纯解析样本 Excel（【无副作用】——不写数据池；供 _load_excel 与 validate_excel 共用）：
          Row 0 = 英文字段名（header）
          Row 1 = 中文标签（跳过）
          Row 2 = 格式提示（跳过）
          Row 3+ = 数据
        返回 (df, report)；report 含列匹配诊断与 df 内的特征/标签列名，供校验做行级判定。
        """
        try:
            # 读取所有行，用第 0 行作为列名
            df_raw = pd.read_excel(file_path, header=0, skiprows=[1, 2])
            df_raw.columns = [str(c).strip() for c in df_raw.columns]

            # ── #4：期望列按 schema 感知（有 _schema_override 用其列，否则针状焦硬编码）──
            # 与 export_template 同源，保证「动态模板导出→填数→导入」表头按工艺对齐。
            # ⚠ Excel 自描述优先：仅当 schema 列与本 Excel 表头确有交集时才采用 schema；
            #   否则（如用「字段字典 schema」去训练「内置/导出模板 Excel」，两套列名不同）
            #   回退用模板固定列，避免 schema 列与表头全不匹配导致后续 0 特征。
            _ov = self._schema_override or {}
            _ov_feats = list(_ov.get('feature_cols') or [])
            _ov_labels = list(_ov.get('label_cols') or [])
            _hdr = set(str(c).strip() for c in df_raw.columns)
            if (any(c in _hdr for c in _ov_feats)) or (any(c in _hdr for c in _ov_labels)):
                exp_features = _ov_feats or list(self.EXCEL_FEATURE_COLS)
                exp_labels = _ov_labels or list(self.EXCEL_LABEL_COLS)
            else:
                exp_features = list(self.EXCEL_FEATURE_COLS)
                exp_labels = list(self.EXCEL_LABEL_COLS)
            _n_feat_exp = len(exp_features)
            _n_all_exp = _n_feat_exp + len(exp_labels)

            # ── 列名匹配（三级容错策略）──────────────────────────────────────────
            # Level-1：精确匹配
            available_features = [c for c in exp_features if c in df_raw.columns]
            available_labels   = [c for c in exp_labels   if c in df_raw.columns]

            # Level-2：模糊匹配——对期望列中尚未命中的列，
            #   尝试去掉尾部 _数字 后缀再匹配（如 density_20 → density）。
            #   目的：兼容任务实际 field_code 命名（density）与 Excel 模板命名（density_20）
            #   之间的惯用差异，无需强制用户改表头。
            import re as _re
            col_set = set(df_raw.columns)
            rename_fuzzy: dict = {}   # Excel列名 → 标准列名
            matched_fuzzy_features = []
            for std in exp_features:
                if std in col_set:
                    continue  # 已精确命中，跳过
                stem = _re.sub(r'_\d+$', '', std)   # density_20 → density
                if stem != std and stem in col_set:
                    rename_fuzzy[stem] = std          # 将 Excel 列 'density' 重命名为 'density_20'
                    matched_fuzzy_features.append(std)
            matched_fuzzy_labels = []
            for std in exp_labels:
                if std in col_set:
                    continue
                stem = _re.sub(r'_\d+$', '', std)
                if stem != std and stem in col_set:
                    rename_fuzzy[stem] = std
                    matched_fuzzy_labels.append(std)
            if rename_fuzzy:
                df_raw = df_raw.rename(columns=rename_fuzzy)
                col_set = set(df_raw.columns)
                available_features = [c for c in exp_features if c in col_set]
                available_labels   = [c for c in exp_labels   if c in col_set]

            # Level-3：列名完全不匹配时按位置推断（最后兜底，按期望列数切分）
            if not available_features:
                numeric_cols = df_raw.select_dtypes(include='number').columns.tolist()
                available_features = numeric_cols[:_n_feat_exp]
                available_labels = numeric_cols[_n_feat_exp:_n_all_exp] if len(numeric_cols) > _n_feat_exp else []

            # ── 匹配报告（方便用户诊断契约问题）───────────────────────────────────
            missing_features = [c for c in exp_features if c not in col_set]
            missing_labels   = [c for c in exp_labels   if c not in col_set]
            fuzzy_applied = list(rename_fuzzy.values())
            if missing_features or missing_labels:
                print(f'[ML] Excel 列名匹配报告 — 精确命中特征: {available_features}, '
                      f'精确命中标签: {available_labels}, '
                      f'模糊匹配（去尾缀）: {fuzzy_applied}, '
                      f'未匹配特征（将被忽略）: {missing_features}, '
                      f'未匹配标签（将被忽略）: {missing_labels}')
                print(f'[ML] 提示: 如未匹配列较多，请检查 Excel 表头是否使用了以下期望名称（或其去掉_数字后缀的形式）:')
                print(f'  特征列期望: {exp_features}')
                print(f'  标签列期望: {exp_labels}')

            keep_cols = available_features + available_labels
            df = df_raw[keep_cols].copy()

            # 重命名到标准标签列名（仅位置兜底命中时需要；精确/模糊命中时 orig 已是标准名）
            rename_map = {}
            for i, orig in enumerate(available_labels):
                if i < len(exp_labels):
                    rename_map[orig] = exp_labels[i]
            df.rename(columns=rename_map, inplace=True)

            # 数值化，删除全空行
            df = df.apply(pd.to_numeric, errors='coerce')
            df.dropna(how='all', inplace=True)

            # df 内最终的特征/标签列名（标签已 rename 到标准名；特征保持原名）
            feat_cols_in_df = list(available_features)
            label_cols_in_df = [rename_map.get(c, c) for c in available_labels]
            report = {
                'feat_cols': feat_cols_in_df,
                'label_cols': label_cols_in_df,
                'missing_features': missing_features,
                'missing_labels': missing_labels,
                'fuzzy_applied': fuzzy_applied,
            }
            return df, report

        except Exception as e:
            raise ValueError(f'Excel 解析失败: {e}')

    def _load_excel(self, file_path: str, pd):
        """解析 Excel 并【写入数据池】（训练路径用）；解析逻辑复用 _parse_excel_df。"""
        df, _report = self._parse_excel_df(file_path, pd)
        with self._lock:
            self._data_pool.extend(df.to_dict(orient='records'))
        return df

    def validate_excel(self, file_path: str) -> dict:
        """
        训练前【只读】预检：解析 Excel（不写数据池），返回列匹配 + 行级有效性 + 与池内重复统计，
        供前端在真正训练前弹确认卡。任何缺列/无标签/全重复都不在此阻断，由用户看清后决定是否训。
        """
        if not self.check_ml_available():
            return {'ok': False, 'error': f'ML 依赖未安装: {self._ml_modules.get("error", "unknown")}'}
        if not os.path.exists(file_path):
            return {'ok': False, 'error': f'文件不存在: {file_path}'}
        try:
            pd = self._ml_modules['pd']
            df, report = self._parse_excel_df(file_path, pd)
            df = df.reset_index(drop=True)   # dropna 后索引可能不连续，重置以对齐回退 Series
            feat_cols = report['feat_cols']
            label_cols = report['label_cols']
            total = int(len(df))

            # 行级有效性：可训练 = 至少 1 个特征值 + 至少 1 个标签值（非 NaN）
            if total > 0 and feat_cols:
                feat_has = df[feat_cols].notna().any(axis=1)
            else:
                feat_has = pd.Series([False] * total)
            if total > 0 and label_cols:
                label_has = df[label_cols].notna().any(axis=1)
            else:
                label_has = pd.Series([False] * total)
            trainable_mask = (feat_has & label_has)
            trainable = int(trainable_mask.sum())
            missing_label_rows = int((~label_has).sum())
            missing_feature_rows = int((feat_has.eq(False) & label_has).sum())  # 有标签但无特征

            # 文件内重复（按特征+标签列签名）
            sig_cols = feat_cols + label_cols
            dup_in_file = int(df[sig_cols].duplicated().sum()) if (total > 0 and sig_cols) else 0

            # 与池内重复：按相同列签名比对当前数据池
            dup_in_pool = 0
            if total > 0 and sig_cols:
                def _sig(rec):
                    vals = []
                    for c in sig_cols:
                        v = rec.get(c, None)
                        try:
                            v = round(float(v), 6)
                        except (TypeError, ValueError):
                            v = None
                        vals.append(v)
                    return tuple(vals)
                with self._lock:
                    pool_sigs = set()
                    for s in self._data_pool:
                        pool_sigs.add(_sig(s))
                for rec in df.to_dict(orient='records'):
                    if _sig(rec) in pool_sigs:
                        dup_in_pool += 1

            # 新样本估算（可训练且不与池内重复）
            new_trainable = max(0, trainable - dup_in_pool)
            return {
                'ok': True,
                'total': total,
                'trainable': trainable,
                'missing_label_rows': missing_label_rows,
                'missing_feature_rows': missing_feature_rows,
                'dup_in_file': dup_in_file,
                'dup_in_pool': dup_in_pool,
                'new_trainable': new_trainable,
                'feat_cols': feat_cols,
                'label_cols': label_cols,
                'missing_features': report['missing_features'],
                'missing_labels': report['missing_labels'],
                'fuzzy_applied': report['fuzzy_applied'],
                'pool_size': len(self._data_pool),
                'enough': trainable >= 5,
            }
        except Exception as e:
            return {'ok': False, 'error': f'预检失败: {e}'}

    # ── 数据池 <-> DataFrame ──────────────────

    def _pool_to_dataframe(self, pd, schema_snapshot=None):
        with self._lock:
            pool = list(self._data_pool)
        if not pool:
            return None

        # ── 时间衰减权重：半衰期 180 天，叠加到 _sample_weight ─────────────
        # 逻辑：最新样本权重不变（decay=1.0），比它早 180 天的样本权重减半。
        # 向后兼容：旧样本无 _recorded_at 时 decay=1.0（不惩罚），逐步过渡。
        # R47：基准时刻是“池内最新样本”而不是 `datetime.now()`——详见
        # compute_time_decay_factors 的注释：以当前时刻为基准只会给全体权重乘一个
        # 无业务含义的公共常数，却足以让同一份数据池每隔约 26 秒重训就得到不同模型。
        _recorded_at_values = [s.get('_recorded_at') for s in pool]
        decay_factors = compute_time_decay_factors(_recorded_at_values)
        # R53：分层报告需要时间轴，而 `_recorded_at` 在下面被剥掉（它是字符串、会被
        # 特征转换当成 NaN）。保留的是**相对池内最新样本的天数**——与衰减同一个基准、
        # 同样不读墙上时钟，因此不给 R47 的确定性开口子。
        age_days_values = compute_sample_age_days(_recorded_at_values)

        processed = []
        for s, time_decay, _age_days in zip(pool, decay_factors, age_days_values):
            s = dict(s)
            s.pop('_recorded_at', None)
            s['_sample_age_days'] = None if _age_days is None else round(float(_age_days), 6)
            # 将衰减因子叠加到现有采纳权重（_sample_weight 由 P2-T9 按 A/B/C 类设置）
            base_w = float(s.get('_sample_weight', 1.0) or 1.0)
            s['_sample_weight'] = round(base_w * time_decay, 6)
            processed.append(s)

        df = pd.DataFrame(processed)
        # V5.5 M1：批次号/采样时间是验证切分元数据，不一定是数值特征。过去对整个
        # DataFrame 做 to_numeric 会把 "B2026-01"、ISO 时间戳全部变成 NaN，导致
        # group/time 验证看似配置成功却必然不可用。只为显式验证字段保留原始列值；
        # 特征/标签仍在后续按 schema 显式转为 float。
        validation_fields = []
        cfg = self._schema_override if schema_snapshot is None else schema_snapshot
        if isinstance(cfg, dict):
            validation_fields = [
                f for f in [cfg.get('validation_group_field'),cfg.get('validation_time_field')]
                if f and f in df.columns
            ]
        validation_columns = {f: df[f].copy() for f in validation_fields}
        df = df.apply(pd.to_numeric, errors='coerce')
        for field, values in validation_columns.items():
            df[field] = values
        df.dropna(how='all', inplace=True)
        return df

    # ── 特征提取（从 context JSON）────────────

    def _extract_features_from_context(self, context: dict):
        """从运行时 context JSON 中提取与训练时相同的特征向量"""
        if not self._feature_cols:
            return None
        np = self._ml_modules['np']
        # 统一特征提取（原料扁平+嵌套、工艺参数 actual_value、数据质量计数），与训练列对齐
        row = _extract_feature_row(context)

        # 按训练时的列顺序组装
        import math
        features = []
        for col in self._feature_cols:
            val = row.get(col)
            if type(val) in (int,float) and math.isfinite(float(val)):
                features.append(float(val))
            else:
                features.append(self._feature_medians.get(col, 0.0))
        return features

    def compute_input_coverage(self, context: dict) -> dict:
        """GX-6：如实统计预测输入中"真实命中训练特征"的比例。

        缺失/非数值特征在 _extract_features_from_context 中会被训练中位数（无则 0.0）静默填充，
        导致"看起来完成分析、实际只部分数据参与"。此处产出 covered/total/coverage 供下游对
        低覆盖输入的预测及其经济衍生显式降级提示（不改变填充行为，只让填充可感知）。
        """
        return observed_coverage(_extract_feature_row(context), self._feature_cols, self._feature_gains)

    def compute_feature_alignment(self, context: dict) -> dict:
        """V6.1 M9：模型特征契约 vs 运行时 payload 的对齐判定（winfeat.v1）。

        与 compute_input_coverage 的区别：coverage 只如实统计"多少列被中位数填充"，
        本方法判定"被填充的列里有没有契约声明 missing_policy='report_degraded' 的列"
        （v1 = window.std）——有则显式 degraded，结果不得再被表述为等价预测
        （TC61-NEG-032：训练有 field__std 而预测 payload 缺该列时，不能静默补齐后宣称等价）。
        判据取自契约条目本身，不硬编码特征族：window.mean 声明的是 median_fill_report，
        缺失只计入 missing/missing_rate 与既有 input_coverage，不置 degraded。
        模型工件契约与运行时契约版本/哈希不一致 → 结构化 blocker（调用方阻断，
        不得静默对齐——未来版本的特征派生规则可能不同，对齐即错值）。
        """
        import math as _math
        row = _extract_feature_row(context) if self._feature_cols else {}
        missing, missing_window, missing_degrade = [], [], []
        for col in (self._feature_cols or []):
            val = row.get(col)
            ok = isinstance(val, (int, float)) and not isinstance(val, bool) and _math.isfinite(float(val))
            if not ok:
                missing.append(col)
                # 窗统计族缺失（mean+std）：信息项，供排查用。
                if _wf_is_enabled_window_stat_key(col):
                    missing_window.append(col)
                # 降级判据只认契约声明的 missing_policy='report_degraded'（v1 = window.std）。
                # 基础均值列声明的是 median_fill_report，缺失如实计入 missing/missing_rate
                # 与既有 input_coverage，但不置 degraded——否则日常缺一列就报降级，
                # __std 缺失这个真信号会被淹掉。
                if _wf_is_report_degraded_key(col):
                    missing_degrade.append(col)
        total = len(self._feature_cols or [])
        model_schema = self._window_feature_schema if isinstance(self._window_feature_schema, dict) else None
        blockers = []
        if model_schema is not None:
            if model_schema.get('version') != _WF_SCHEMA_VERSION:
                blockers.append('window_feature_schema_version_unsupported')
            elif model_schema.get('hash') != _WF_SCHEMA_HASH:
                blockers.append('window_feature_schema_hash_mismatch')
        reasons = (['window_feature_median_filled'] if missing_degrade else []) + blockers
        return {
            'model_schema_version': (model_schema or {}).get('version'),
            'model_schema_hash': (model_schema or {}).get('hash'),
            'runtime_schema_version': _WF_SCHEMA_VERSION,
            'runtime_schema_hash': _WF_SCHEMA_HASH,
            # legacy 模型（无契约记录）无法证明一致，如实 False——不伪造对齐。
            'schema_match': model_schema is not None and not blockers,
            'missing_features': missing[:50],
            'missing_window_features': missing_window[:50],
            # 触发降级的列（missing_policy='report_degraded'），是 missing_window 的子集。
            'missing_degrade_features': missing_degrade[:50],
            'missing_rate': round(len(missing) / total, 4) if total > 0 else None,
            'degraded': bool(missing_degrade) or bool(blockers),
            'degrade_reasons': reasons,
            'blockers': blockers,
        }

    # ── 持久化辅助 ────────────────────────────

    def _load_persisted_state(self):
        """启动时仅恢复轻量数据；模型反序列化交给监听后的异步预热。"""
        # 【修复 #23】数据池加载必须独立于模型存在性：机理发现 / 采样建议 / DAG 等只需数据池、
        #   不需已训练模型。此前数据池加载放在本方法末尾，而方法开头「无 META_FILE / 无 SCALER_FILE」
        #   会 return 整个方法 → 有 data_pool.json 但尚未训练模型的工艺，其 324 条样本永不入内存，
        #   机理发现误报「数据池为空」。故先无条件加载数据池，再恢复模型。
        try:
            if os.path.exists(self.DATA_POOL_FILE):
                with open(self.DATA_POOL_FILE, 'r', encoding='utf-8') as f:
                    self._data_pool = json.load(f)
                print(f'[ML] 已恢复数据池: {len(self._data_pool)} 条')
                existing_sids = [s['_sid'] for s in self._data_pool if isinstance(s.get('_sid'), int)]
                if existing_sids:
                    self._next_sid = max(existing_sids) + 1
        except Exception:
            pass

        # 恢复训练版本历史（重启后不再清零；仅保留最近 20 条）
        try:
            if os.path.exists(self.VERSION_LOG_FILE):
                with open(self.VERSION_LOG_FILE, 'r', encoding='utf-8') as f:
                    _vlog = json.load(f)
                if isinstance(_vlog, list):
                    self._version_log = _vlog[-20:]
                    print(f'[ML] 已恢复训练版本历史: {len(self._version_log)} 条')
        except Exception as e:
            print(f'[ML] 恢复训练版本历史失败（跳过）: {e}')
        self._model_restore_pending = os.path.exists(self.META_FILE)

    def _restore_persisted_model(self, modules: dict):
        """预热线程中恢复模型工件；调用时不得持有状态锁或训练锁。

        V6.7 J30 现场：整池替换写入 8.3MB data_pool.json 时，训练直接失败在
        「ML 工件哈希不匹配: data_pool.json」——而事后磁盘上的池与清单其实逐位一致。
        真因是**读写并发**：写侧 _persist_json_artifact 在 _artifact_lock 内
        「原子写盘 + 重签清单」成对完成（R33 已修过“写盘与签名不成对”），
        但读侧这里的 verify_ml_artifacts / safe_joblib_load **一把锁都不持**。
        侧车冷启动那次 prewarm 正在 import xgboost（慢），等它走到恢复模型时，
        恰好落在写盘完成、清单尚未重签完的那一瞬 ⇒ 校验必然失败。
        窗口的根因不是“校验太严”，是读侧没有和写侧互斥——所以修在这里。

        锁序：写侧是 self._lock → _artifact_lock，读侧只取 _artifact_lock，
        单向无环，不会与状态锁/训练锁形成死锁。
        """
        if not self._model_restore_pending:
            return
        with self._artifact_lock:
            self._restore_persisted_model_locked(modules)

    def _restore_persisted_model_locked(self, modules: dict):
        try:
            with open(self.META_FILE, 'r', encoding='utf-8') as f:
                meta = json.load(f)
            joblib = modules['joblib']

            # S2：模型目录必须先通过应用生成的哈希清单，之后才允许任何
            # joblib/pickle 反序列化。这里保留 joblib 依赖句柄只用于训练路径，
            # 恢复路径一律走 safe_joblib_load。
            # R33：只有 data_pool.json 这一个纯样本缓存可以被"隔离后继续"，
            # 其余任何工件（含全部 pickle 与 model_meta.json）一律 fail-closed。
            try:
                verify_ml_artifacts(self._model_dir)
            except MlArtifactIntegrityError as integrity_error:
                # V6.8 H10：版本目录是不可变的信任根——不得「隔离后重签」，任何不一致一律 fail-closed。
                if self._version_run_id is not None or not self._quarantine_untrusted_data_pool(integrity_error):
                    raise
                verify_ml_artifacts(self._model_dir)

            if not os.path.exists(self.SCALER_FILE):
                return
            scaler = safe_joblib_load(self.SCALER_FILE, self._model_dir, 'scaler')

            models = {}
            for target in meta.get('target_cols', []):
                model_path = self.MODEL_FILE_PREFIX + target + '.pkl'
                if os.path.exists(model_path):
                    models[target] = safe_joblib_load(model_path, self._model_dir, 'model')

            if models:
                self._models = models
                self._scaler = scaler
                self._feature_cols = meta.get('feature_cols', [])
                self._target_cols = meta.get('target_cols', [])
                self._last_metrics = meta.get('metrics', {})
                self._feature_medians = meta.get('feature_medians', {})
                # V6.8 H10：这套权重的身份与训练时数据池规模（版本引擎据此复现「样本支持度」，不依赖当前数据池）。
                self._loaded_training_run_id = meta.get('training_run_id')
                self._support_sample_count = meta.get('support_sample_count', meta.get('sample_count'))
                # V6.1 M9：恢复模型工件的特征契约身份；旧模型无此键 → None（legacy 如实标记）。
                self._window_feature_schema = meta.get('window_feature_schema')
                self._target_ref_stats = meta.get('target_ref_stats', {})
                self._feature_gains = meta.get('feature_gains', {})
                self._training_coverage = meta.get('training_coverage', {})
                self._training_ref_stats = meta.get('psi_ref_stats', {})
                self._calibration_residuals = meta.get('calibration_residuals', {})
                self._conformal_method = meta.get('conformal_method', {})   # W3-6
                self._interval_calibration = meta.get('interval_calibration', {})
                self._cqr_calibration = meta.get('cqr_calibration', {})
                self._cvar_calibration = meta.get('cvar_calibration', {})
                self._model_card_evidence = meta.get('model_card_evidence', {})
                self._error_drift = meta.get('error_drift', {})             # W3-6
                # Load quantile models
                q10_models = {}
                q90_models = {}
                for target in meta.get('target_cols', []):
                    q10_path = self.MODEL_FILE_PREFIX + target + '_q10.pkl'
                    q90_path = self.MODEL_FILE_PREFIX + target + '_q90.pkl'
                    if os.path.exists(q10_path):
                        q10_models[target] = safe_joblib_load(q10_path, self._model_dir, 'model')
                    if os.path.exists(q90_path):
                        q90_models[target] = safe_joblib_load(q90_path, self._model_dir, 'model')
                self._q10_models = q10_models
                self._q90_models = q90_models
                self._model_type = meta.get('model_type', 'xgboost')
                # G1：恢复 MSPC 控制限（存于 meta，无需独立文件）
                self._mspc = meta.get('mspc_info')
                if self._mspc:
                    print(f'[ML] G1 已恢复 MSPC（{self._mspc.get("n_components")} 主成分）')
                self._applicability_domain = meta.get('applicability_domain')
                if self._applicability_domain:
                    print('[ML] L1 已恢复应用域三重证据工件')
                self._hierarchical_batch_models = meta.get('hierarchical_batch_models') or {}
                self._hierarchical_batch_field = meta.get('hierarchical_batch_field')
                # P6-5：恢复灰箱物理基线（系数随 meta 持久化）
                self._baselines = meta.get('baselines') or {}
                if self._baselines:
                    print(f'[ML] P6-5 已恢复 {len(self._baselines)} 个目标的物理基线')
                # 加载 OOD 检测器（可选）
                if os.path.exists(self.OOD_DETECTOR_FILE):
                    try:
                        self._ood_detector = safe_joblib_load(self.OOD_DETECTOR_FILE, self._model_dir, 'detector')
                        print('[ML] 已恢复 OOD 检测器')
                    except Exception as e:
                        print(f'[ML] OOD 检测器加载失败（跳过）: {e}')
                # ADV-4: 恢复 K-Means 分群信息
                kmeans_info = meta.get('kmeans_info')
                # P6-4: 恢复簇特征/子模型开关状态（cluster_centers/n_clusters/sample_counts 由下方既有逻辑恢复）
                self._cluster_submodels_enabled = bool(meta.get('cluster_submodels_enabled', False))
                self._cluster_feature_active = bool(kmeans_info.get('cluster_feature_active', False)) if kmeans_info else False
                if kmeans_info and kmeans_info.get('n_clusters', 0) > 0:
                    try:
                        n_c = kmeans_info['n_clusters']
                        self._cluster_centers = kmeans_info.get('cluster_centers')
                        self._cluster_sample_counts = kmeans_info.get('cluster_sample_counts', [])
                        self._n_clusters = n_c
                        if os.path.exists(self.CLUSTER_DIR):
                            for c in range(n_c):
                                c_models = {}
                                for target in meta.get('target_cols', []):
                                    c_path = os.path.join(self.CLUSTER_DIR, f'c{c}_{target}.pkl')
                                    if os.path.exists(c_path):
                                        c_models[target] = safe_joblib_load(c_path, self._model_dir, 'cluster')
                                if c_models:
                                    self._cluster_models[c] = c_models
                        if self._cluster_feature_active:
                            print(f'[ML] P6-4 已恢复 {n_c} 个工况簇中心（_cluster_id 序数特征路径）')
                        else:
                            print(f'[ML] ADV-4 已恢复 {n_c} 个工况簇子模型')
                    except Exception as _ce:
                        print(f'[ML] ADV-4/P6-4 簇信息恢复失败（跳过）: {_ce}')
                # P6-7：恢复 GPR permutation importance（存于 meta）
                self._gp_feature_importances = meta.get('gp_feature_importances') or {}
                if self._gp_feature_importances:
                    print(f'[ML] P6-7 已恢复 GPR permutation importance（{len(self._gp_feature_importances)} 个目标）')
                # P6-6：恢复链式多目标链序与链特征列定义（meta.chained_info）
                _ci = meta.get('chained_info')
                if _ci and _ci.get('enabled') and _ci.get('chain_order'):
                    self._chained_enabled = True
                    self._chain_order = list(_ci.get('chain_order') or [])
                    self._chain_cols_for = {k: list(v) for k, v in (_ci.get('chain_cols_for') or {}).items()}
                    print(f'[ML] P6-6 已恢复链式多目标（链序 {len(self._chain_order)} 项）')
                else:
                    self._chained_enabled = False
                    self._chain_order = []
                    self._chain_cols_for = {}
                self._status = self.STATUS_DONE
                self._message = f'已恢复 [{self._model_type}] 模型（训练于 {meta.get("trained_at", "未知")}）'
                self._model_restore_pending = False
                print(f'[ML] 已恢复 {len(models)} 个 {self._model_type} 模型: {list(models.keys())}')
        except Exception as e:
            # 模型工件损坏属于预热失败，不能静默伪装成“无模型”。
            raise RuntimeError(f'恢复模型失败: {e}') from e

    # V6.5 R33：受信目录内的纯数据 JSON 工件——写盘与清单重签必须成对 ───────

    def _persist_json_artifact(self, path: str, payload):
        """把一个纯数据 JSON 工件原子落盘，并**在同一把锁内立即重新签名**清单。

        缺陷背景（R33 实测）：旧实现在 `add_samples()` 里同步写 `data_pool.json`，
        而 `write_trust_manifest()` 只在训练成功收尾时才调用。训练只要在这两步之间
        失败（样本过少、异常、进程被杀），磁盘上的池与清单登记的 sha256 就永久对不上；
        下一次冷启动的 `verify_ml_artifacts()` 必然 fail-closed，而且重启只会再失败
        一次——必须有人手工恢复文件。窗口的根因不是"校验太严"，是"写盘与签名不成对"，
        所以修在这里，而不是去放宽校验。
        """
        with self._artifact_lock:
            atomic_write_json(path, payload)
            write_trust_manifest(self._model_dir)

    # 唯一允许"校验不过就隔离后继续"的工件。**不得**扩展到任何 pickle，也不得
    # 扩展到 model_meta.json / version_log.json：见 _quarantine_untrusted_data_pool。
    QUARANTINABLE_ARTIFACTS = ('data_pool.json',)

    def _quarantine_untrusted_data_pool(self, integrity_error) -> bool:
        """R33 冷启动自愈：把无法通过清单校验的数据池隔离掉，返回是否已处置。

        为什么只有 data_pool.json 能走这条路（这条论证是本修法的安全前提）：

        1. **它不是反序列化面。** 它由 `json.load()` 读取，内容只可能是 JSON 值，
           不能触发任何全局对象解析——这正是 safe_artifact_loader 白名单要防的东西。
           `.pkl` / `.joblib` 一律不得走这条路：清单是它们唯一的准入依据。
        2. **它不决定加载哪个 pickle。** 决定 target/feature 列与要载入的
           `xgb_model_*.pkl` / `clusters/c*_*.pkl` 文件名的是 `model_meta.json`；
           篡改 meta 能操纵"哪个白名单内的 pickle 被当成什么用途加载"，因此
           meta 同样保持 fail-closed，不在本清单内。
        3. **自愈方式是丢弃，不是采信。** 我们从不把校验不过的内容读进来再重签
           放行——那等于给"绕过清单"开了一个入口。可疑文件被移出信任根，内存池
           清空，然后按**磁盘剩余的实际内容**重签。任何时刻都不存在"未经校验的
           内容被当作可信"的状态。
        4. **丢弃是可承受的。** 数据池是运行缓存（见 add_samples 注释：正式入口以
           replace_pool 从 SQLite 重建完整有效池），不是唯一事实源；且隔离不是删除，
           原文件带时间戳留在 <model_dir>.quarantine/ 供人工取证。

        没有这条自愈，任何一次"池已写盘、清单未更新"都会让该工艺永久起不来：
        重启只是把同一个 fail-closed 再跑一遍。
        """
        rel_path = getattr(integrity_error, 'rel_path', None)
        if rel_path not in self.QUARANTINABLE_ARTIFACTS:
            return False
        import shutil
        source = os.path.join(self._model_dir, rel_path)
        quarantine_dir = self._model_dir + '.quarantine'
        moved_to = None
        try:
            if os.path.isfile(source):
                os.makedirs(quarantine_dir, exist_ok=True)
                stamp = time.strftime('%Y%m%dT%H%M%S')
                moved_to = os.path.join(quarantine_dir, f'{rel_path}.{stamp}.untrusted')
                shutil.move(source, moved_to)
            self._data_pool = []
            self._next_sid = 1
            with self._artifact_lock:
                write_trust_manifest(self._model_dir)
        except Exception as recover_error:
            # 自愈本身失败时不得吞掉原始完整性错误：让调用方原样抛出 fail-closed。
            print(f'[ML] 数据池隔离失败，保持 fail-closed: {recover_error}')
            return False
        recovery = {
            'code': 'ML_DATA_POOL_QUARANTINED',
            'rel_path': rel_path,
            'integrity_code': getattr(integrity_error, 'code', None),
            'detail': str(integrity_error),
            'quarantined_to': moved_to,
            'recovered_at': _now_iso(),
            'message': ('数据池与工件清单不一致，已隔离该缓存并重新签名清单；'
                        '样本数暂为 0，由主进程重新推送后恢复。模型工件未受影响。'),
        }
        with self._prewarm_lock:
            self._artifact_recovery = recovery
        print(f'[ML] R33 已隔离不可信数据池: {rel_path} -> {moved_to}')
        return True

    def _save_data_pool(self):
        """数据池落盘 + 清单重签。失败必须抛给调用方——旧实现只打印一行，
        于是"池没写成功"和"池写成功了"在返回值上完全一样。"""
        self._persist_json_artifact(self.DATA_POOL_FILE, self._data_pool)

    def _save_version_log(self):
        """持久化训练版本历史（最近 20 条）。调用方已持有 self._lock，本方法不再重入加锁。
        版本日志同样在清单内，落盘后必须重签，否则与数据池是同一个窗口。"""
        try:
            self._persist_json_artifact(self.VERSION_LOG_FILE, self._version_log)
        except Exception as e:
            print(f'[ML] 保存训练版本历史失败: {e}')

    # ── V6.8 H10：按 training_run_id 保留的不可覆盖版本目录 ─────────────────────
    #
    # 背景：侧车一工艺只有一套固定路径的模型工件，每次训练覆盖；/predict 总用最近一次训练的模型，
    # 候选训练因此会顶掉上岗模型的权重。现在每次带 training_run_id 的训练把产物**另存**到
    # <工艺目录>/versions/<training_run_id>/（一次写成、此后不可覆盖，自带信任清单），
    # 工艺目录里原有那一份仍是「最近一次训练」的兼容入口。/predict 可带 training_run_id 指名版本。

    @staticmethod
    def normalize_version_id(value):
        """合法的版本号（单段安全目录名）原样返回，否则 None。不做 strip / 改写——差一个字符就是另一个版本。"""
        return value if isinstance(value, str) and _VERSION_ID_RE.fullmatch(value) else None

    def support_sample_count(self) -> int:
        """预测「样本支持度」用的样本规模。版本引擎取训练时记录的数据池规模（可复现），其余取当前数据池。"""
        if self._version_run_id is not None and isinstance(self._support_sample_count, int) \
                and not isinstance(self._support_sample_count, bool):
            return self._support_sample_count
        return len(self._data_pool)

    def _assert_version_slot_free(self, training_run_id):
        """训练落盘前的占位检查：返回可用的版本号；无 / 非法 training_run_id → None（沿用旧行为，不建版本目录）。"""
        if not training_run_id:
            return None
        vid = self.normalize_version_id(training_run_id)
        if vid is None:
            print(f'[ML] H10 training_run_id 不是合法目录名，本次训练不建版本目录（兼容旧调用方）: {training_run_id!r}')
            return None
        if os.path.lexists(os.path.join(self._versions_root, vid)):
            raise RuntimeError(f'训练版本目录已存在（{vid}）：同一 training_run_id 不得重复训练，拒绝覆盖已发布的版本')
        return vid

    def _publish_version_dir(self, vid: str, target_cols: list, has_ood: bool, n_clusters: int,
                             cluster_models: dict, q10_targets=(), q90_targets=()) -> str:
        """把本次训练产物逐字节复制到临时目录 → 写清单并自校验 → 原子 rename 成 versions/<vid>/。

        只复制本次**新训练**的工件（目标主模型 / 分位数模型 / 簇子模型 / 尺度器 / OOD / meta），
        不拾取工艺目录里可能残留的旧文件。任何一步失败都清掉临时目录并抛出（训练按失败处理）。
        """
        with self._artifact_lock:
            os.makedirs(self._versions_root, exist_ok=True)
            final = os.path.join(self._versions_root, vid)
            if os.path.lexists(final):
                raise RuntimeError(f'训练版本目录已存在（{vid}），拒绝覆盖')
            tmp = tempfile.mkdtemp(prefix='.tmp-', dir=self._versions_root)
            try:
                def put(src, rel):
                    dst = os.path.join(tmp, *rel.split('/'))
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    shutil.copyfile(src, dst)
                put(self.META_FILE, 'model_meta.json')
                put(self.SCALER_FILE, 'feature_scaler.pkl')
                if has_ood and os.path.exists(self.OOD_DETECTOR_FILE):
                    put(self.OOD_DETECTOR_FILE, 'ood_detector.pkl')
                for t in target_cols:
                    put(self.MODEL_FILE_PREFIX + t + '.pkl', f'xgb_model_{t}.pkl')
                    if t in q10_targets:
                        put(self.MODEL_FILE_PREFIX + t + '_q10.pkl', f'xgb_model_{t}_q10.pkl')
                    if t in q90_targets:
                        put(self.MODEL_FILE_PREFIX + t + '_q90.pkl', f'xgb_model_{t}_q90.pkl')
                for c, per_target in (cluster_models or {}).items():
                    for t in per_target:
                        src = os.path.join(self.CLUSTER_DIR, f'c{c}_{t}.pkl')
                        if os.path.exists(src):
                            put(src, f'clusters/c{c}_{t}.pkl')
                write_trust_manifest(tmp)
                verify_ml_artifacts(tmp)
                last_error = None
                for attempt in range(4):
                    try:
                        os.rename(tmp, final)
                        last_error = None
                        break
                    except PermissionError as exc:   # Windows：索引器 / 杀软偶发占用刚写完的目录
                        last_error = exc
                        time.sleep(0.25 * (attempt + 1))
                if last_error is not None:
                    raise last_error
            except BaseException:
                shutil.rmtree(tmp, ignore_errors=True)
                raise
        print(f'[ML] H10 已发布不可覆盖的模型版本目录: {final}')
        return final

    @classmethod
    def load_version(cls, process_code: str, training_run_id: str):
        """加载一个版本目录为只读「版本引擎」。任何一步不成立都抛 ModelVersionUnavailable，不回退别的版本。

        信任强度与「最近一次训练」恢复同级：版本目录自带清单，先 verify_ml_artifacts 全量校验，
        再经 safe_joblib_load（白名单 + 哈希，同一句柄再核验）反序列化；版本目录不走「隔离后重签」。
        """
        engine = cls(process_code, version_run_id=training_run_id)   # VERSION_ID_INVALID / VERSION_NOT_FOUND
        vid = engine._version_run_id
        if not os.path.isfile(engine.META_FILE) or not os.path.isfile(engine.SCALER_FILE):
            raise ModelVersionUnavailable('VERSION_ARTIFACTS_INCOMPLETE', f'模型版本工件不全（缺 model_meta.json 或 feature_scaler.pkl）：{vid}')
        engine.prewarm_dependencies()
        message = ''
        if isinstance(engine._ml_modules, dict):
            message = str(engine._ml_modules.get('error') or '')
        if engine._dependency_state == 'failed':
            integrity = engine._artifact_integrity is not None or re.search('信任清单|哈希|白名单|信任目录|越过', message)
            raise ModelVersionUnavailable(
                'VERSION_INTEGRITY_FAILED' if integrity else 'VERSION_LOAD_FAILED',
                f'模型版本无法加载（{vid}）：{message}')
        if engine._dependency_state != 'ready':
            raise ModelVersionUnavailable('VERSION_LOAD_FAILED', f'模型版本无法加载（{vid}）：ML 依赖不可用 {message}')
        if not engine._models or set(engine._target_cols) != set(engine._models.keys()):
            raise ModelVersionUnavailable('VERSION_ARTIFACTS_INCOMPLETE', f'模型版本工件不全（目标模型缺失）：{vid}')
        if engine._loaded_training_run_id != vid:
            raise ModelVersionUnavailable(
                'VERSION_RUN_ID_MISMATCH',
                f'模型版本身份对不上：目录 {vid}，工件记录的 training_run_id 是 {engine._loaded_training_run_id!r}')
        return engine

    @staticmethod
    def version_dir_path(process_code: str, vid: str) -> str:
        return os.path.join(ML_MODEL_DIR, process_code or TrainingEngine.DEFAULT_PROCESS_CODE, VERSIONS_DIR_NAME, vid)

    @staticmethod
    def fingerprint_dir(model_dir: str) -> tuple:
        """目录内全部文件的 (相对路径, 大小, mtime_ns)。缓存命中时用来发现「加载之后被改动」，改动即作废重载（重载会重新校验）。
        目录不存在 → 空元组（与任何已缓存的非空指纹不等）。"""
        items = []
        for current, dirs, names in os.walk(model_dir):
            dirs.sort()
            for name in sorted(names):
                path = os.path.join(current, name)
                stat = os.stat(path)
                items.append((os.path.relpath(path, model_dir).replace(os.sep, '/'), stat.st_size, stat.st_mtime_ns))
        return tuple(items)

    def version_summary(self) -> dict:
        return {
            'process_code': self._process_code,
            'training_run_id': self._loaded_training_run_id,
            'model_type': self._model_type,
            'targets': list(self._target_cols),
            'feature_count': len(self._feature_cols),
            'support_sample_count': self.support_sample_count(),
        }

    def list_version_dirs(self) -> list:
        """已发布的版本目录（不含临时目录），按训练时间升序。训练时间只用于排序，读不到 meta 时按目录 mtime。"""
        entries = []
        if not os.path.isdir(self._versions_root):
            return entries
        for name in os.listdir(self._versions_root):
            path = os.path.join(self._versions_root, name)
            if self.normalize_version_id(name) is None or os.path.islink(path) or _is_reparse_point(Path(path)) \
                    or not os.path.isdir(path):
                continue
            trained_at = ''
            try:
                with open(os.path.join(path, 'model_meta.json'), 'r', encoding='utf-8') as handle:
                    trained_at = str((json.load(handle) or {}).get('trained_at') or '')
            except Exception:
                trained_at = ''
            entries.append({'training_run_id': name, 'path': path, 'trained_at': trained_at,
                            'mtime_ns': os.stat(path).st_mtime_ns})
        entries.sort(key=lambda e: (e['trained_at'], e['mtime_ns'], e['training_run_id']))
        return entries

    def prune_versions(self, keep_recent: int, protected_run_ids=()) -> dict:
        """清理旧版本目录：保留最近 keep_recent 个 + 调用方点名保护的（上岗 / 影子期 / 已批准）+ 当前「最近一次训练」。

        返回 {removed, kept, protected_present}，由主进程写审计。只删 versions/ 下合法命名、非链接的子目录；
        残留的 .tmp- 临时目录（训练被杀留下的）超过 1 小时一并清掉。
        """
        keep = max(0, int(keep_recent))
        protected = {self.normalize_version_id(x) for x in (protected_run_ids or [])}
        protected.discard(None)
        removed, kept = [], []
        with self._artifact_lock:
            entries = self.list_version_dirs()
            recent = {e['training_run_id'] for e in (entries[-keep:] if keep else [])}
            latest = self._loaded_training_run_id
            if latest is None:
                # 预热尚未完成时内存里还没有身份：从工艺目录的 model_meta.json 读，宁可多留不可误删。
                try:
                    with open(self.META_FILE, 'r', encoding='utf-8') as handle:
                        latest = (json.load(handle) or {}).get('training_run_id')
                except Exception:
                    latest = None
            for entry in entries:
                rid = entry['training_run_id']
                if rid in protected or rid in recent or rid == latest:
                    kept.append(rid)
                    continue
                shutil.rmtree(entry['path'])
                removed.append(rid)
            if os.path.isdir(self._versions_root):
                for name in os.listdir(self._versions_root):
                    path = os.path.join(self._versions_root, name)
                    if name.startswith('.tmp-') and os.path.isdir(path) and not os.path.islink(path) \
                            and time.time() - os.stat(path).st_mtime > 3600:
                        shutil.rmtree(path, ignore_errors=True)
        return {'removed': removed, 'kept': kept,
                'protected_present': sorted(p for p in protected if p in set(kept))}

    def _set_progress(self, pct: int, msg: str):
        with self._lock:
            self._progress = pct
            self._message = msg

    def set_schema(self, feature_cols: list, label_cols: list, model_type: str = 'xgboost',
                   monotonic: dict = None, hyperparam_search: bool = True, baselines: dict = None,
                   chained_targets: bool = False, validation_mode: str = 'random_kfold',
                   validation_group_field: str = None, validation_time_field: str = None,
                   validation_folds: int = 5, window_feature_schema: dict = None, config_revision=None) -> dict:
        """
        动态设置训练特征、标签列和算法类型。
        model_type 可选值：xgboost（默认）| random_forest | lightgbm | pls（G1 潜变量回归）
        两者均为空则恢复自动检测并重置为 xgboost。

        P6-2：monotonic = {feature_code: {target_field_code: 1|-1}}（单调约束）。
        训练时由 _train_worker 按本次 feature_cols 顺序逐目标重建 monotone_constraints
        元组（元组下标 ↔ 特征列严格对应，由本函数透传、训练侧重建以保证顺序对齐）。

        P6-3：hyperparam_search（默认 True）控制是否在训练时对每个目标做
        XGBoost 随机搜索（仅样本 > 50 时实际执行，60s 时间预算/目标）。
        """
        valid_types = {'xgboost', 'random_forest', 'lightgbm', 'pls', 'gaussian_process'}
        valid_validation_modes = {'random_kfold', 'group_batch', 'time_rolling', 'time_rolling_batch'}
        if model_type not in valid_types:
            return {'ok': False, 'error': f'不支持的 model_type: {model_type}，可选: {sorted(valid_types)}'}
        if validation_mode not in valid_validation_modes:
            return {'ok': False, 'error': f'不支持的 validation_mode: {validation_mode}，可选: {sorted(valid_validation_modes)}'}
        try:
            validation_folds = int(validation_folds)
        except (TypeError, ValueError):
            return {'ok': False, 'error': 'validation_folds 必须是整数'}
        if validation_folds < 2 or validation_folds > 10:
            return {'ok': False, 'error': 'validation_folds 必须在 2 至 10 之间'}
        if baselines is not None and not isinstance(baselines, dict):
            return {'ok': False, 'error': 'baselines 必须是按目标字段索引的对象'}
        baseline_specs = baselines or {}
        for baseline_target, baseline_spec in baseline_specs.items():
            if baseline_target not in label_cols:
                return {'ok': False, 'error': f'基线目标 {baseline_target} 不在 label_cols 中'}
            try:
                _baselines.validate_baseline_spec(baseline_spec, feature_cols, baseline_target)
            except Exception as error:
                return {'ok': False, 'error': str(error)}
        if baseline_specs and window_feature_schema is None:
            return {'ok': False, 'error': 'H2 灰箱模型必须显式声明 window_feature_schema，禁止训练/推理 schema 漂移'}
        # V6.1 M2：group_batch 只能消费样本身份元数据，禁止调用方拿任意业务列伪装批次。
        if validation_mode == 'group_batch' and validation_group_field != '_production_batch_id':
            return {'ok': False, 'error': 'group_batch 必须使用真实 _production_batch_id 元数据'}
        if validation_mode == 'time_rolling_batch' and validation_group_field != '_production_batch_id':
            return {'ok': False, 'error': 'time_rolling_batch 必须使用真实 _production_batch_id 元数据'}
        if validation_mode in ('time_rolling', 'time_rolling_batch') and not validation_time_field:
            return {'ok': False, 'error': f'{validation_mode} 必须声明真实时间字段'}
        # V6.1 M9：调用方声明的特征契约必须形态完整（version/hash 均为非空字符串），
        # 畸形声明比不声明更糟——它会把错误的契约身份写进模型工件。
        if window_feature_schema is not None:
            if not isinstance(window_feature_schema, dict) \
                    or not isinstance(window_feature_schema.get('version'), str) \
                    or not window_feature_schema.get('version', '').strip() \
                    or not isinstance(window_feature_schema.get('hash'), str) \
                    or not window_feature_schema.get('hash', '').strip():
                return {'ok': False, 'error': 'window_feature_schema 必须是 {version: str, hash: str} 且均非空'}
        with self._lock:
            if config_revision is not None and not valid_revision(config_revision):
                return {'ok':False,'code':'TRAINING_CONFIG_REVISION_REQUIRED','error':'配置版本无效'}
            if self._status == self.STATUS_TRAINING:
                return {'ok':False,'code':'TRAINING_CONFIG_BUSY','error':'训练正在使用已确认配置'}
            if not feature_cols or not label_cols:
                next_schema = None
            else:
                next_schema = {
                    'feature_cols': feature_cols,
                    'label_cols': label_cols,
                    'config_revision':config_revision,
                    'model_type': model_type,
                    'monotonic': monotonic or {},
                    'hyperparam_search': bool(hyperparam_search),
                    'baselines': baseline_specs,   # H2：{target: {type, features}}
                    'hybrid_contract': ('hybrid_model.v1' if baseline_specs else None),
                    'chained_targets': bool(chained_targets),   # P6-6：链式多目标开关
                    # V5.5 M1：验证策略不从样本特征中猜测；group/time 字段由调用方显式指定。
                    'validation_mode': validation_mode,
                    'validation_group_field': (validation_group_field or '').strip() or None,
                    'validation_time_field': (validation_time_field or '').strip() or None,
                    'validation_folds': validation_folds,
                    # V6.1 M9：训练侧声明的特征契约（未声明 → 训练落 meta 时用内置镜像当前版本兜底）。
                    'window_feature_schema': window_feature_schema,
                }
            if config_revision is not None:
                if (self._config_confirmed and (config_revision < self._config_revision or
                        (config_revision == self._config_revision and self._schema_override != next_schema))):
                    return {'ok':False,'code':'TRAINING_CONFIG_REVISION_MISMATCH','error':'同代配置不可变或版本落后'}
                self._persist_json_artifact(self._schema_cache_path, {'process_code':self._process_code,'config_revision':config_revision,'config':next_schema})
            self._schema_override = next_schema
            self._config_revision = config_revision
            self._config_confirmed = config_revision is not None
        return {'ok': True, 'process_code':self._process_code, 'config_revision':config_revision, 'feature_count': len(feature_cols), 'label_count': len(label_cols),
                'model_type': model_type,
                'monotonic_features': len(monotonic or {}),
                'hyperparam_search': bool(hyperparam_search),
                'baseline_targets': len(baselines or {}),
                'chained_targets': bool(chained_targets),
                'validation_mode': validation_mode,
                'validation_group_field': (validation_group_field or '').strip() or None,
                'validation_time_field': (validation_time_field or '').strip() or None,
                'validation_folds': validation_folds}

    def _build_validation_splits(self, np, pd, KFold, n_valid, mode, folds,
                                 group_values=None, time_values=None):
        """构造 M1 验证切分，返回 ([(train_idx, validation_idx), ...], metadata)。

        group/time 模式的输入字段缺失或不可用时返回空切分和明确 warning。这里刻意
        不回退到随机 KFold：跨批/跨时间泛化是一项不同声明，静默替换会制造虚假的
        工业验证证据。
        """
        info = {
            'split_mode': mode,
            'requested_folds': int(folds),
            'used_folds': 0,
            'available': False,
            'warning': None,
            # V6.7 J33：分组验证的**证据强度**。有效分组太少时跨组评估统计上本就无力
            # （首客只有 3 个生产批次、且 1510/98/98 极不均衡，有一折是用 196 条预测 1510 条）。
            # 这个数字必须随指标一起公布，让看的人知道这份评估有多少分量。None = 非分组验证。
            'groups': None,
        }
        if n_valid < 10:
            info['warning'] = f'有效样本 {n_valid} < 10，交叉验证不可用'
            return [], info
        requested = min(int(folds), max(2, n_valid // 3))
        if mode == 'random_kfold':
            if KFold is None:
                info['warning'] = 'scikit-learn KFold 不可用，随机交叉验证不可用'
                return [], info
            kf = KFold(n_splits=requested, shuffle=True, random_state=42)
            splits = [(tr, vl) for tr, vl in kf.split(np.arange(n_valid))]
        elif mode == 'group_batch':
            if group_values is None:
                info['warning'] = 'group_batch 需要 validation_group_field，当前未提供；请显式改选 random_kfold 或补齐批次字段'
                return [], info
            groups = np.asarray(group_values, dtype=object)
            def _missing_group(value):
                try:
                    return value is None or bool(pd.isna(value)) or not str(value).strip()
                except (TypeError, ValueError):
                    return value is None or not str(value).strip()
            invalid = [g for g in groups if _missing_group(g)]
            unique_groups = sorted({str(g) for g in groups if not _missing_group(g)})
            if invalid or len(unique_groups) < 2:
                info['warning'] = 'group_batch 的批次字段存在空值或有效批次不足 2 个；未回退到随机验证'
                return [], info
            try:
                from sklearn.model_selection import GroupKFold
                info['groups'] = len(unique_groups)
                n_splits = min(requested, len(unique_groups))
                splitter = GroupKFold(n_splits=n_splits)
                splits = [(tr, vl) for tr, vl in splitter.split(np.arange(n_valid), groups=groups)]
                for tr, vl in splits:
                    if set(str(groups[i]) for i in tr) & set(str(groups[i]) for i in vl):
                        info['warning'] = 'group_batch 检测到同一生产批次跨训练/验证集；已阻断'
                        return [], info
            except Exception as e:
                info['warning'] = f'group_batch 切分失败：{e}；未回退到随机验证'
                return [], info
        elif mode == 'time_rolling':
            if time_values is None:
                info['warning'] = 'time_rolling 需要 validation_time_field，当前未提供；请显式改选 random_kfold 或补齐时间字段'
                return [], info
            try:
                parsed = pd.to_datetime(time_values, errors='coerce', utc=True)
                if bool(parsed.isna().any()):
                    info['warning'] = 'time_rolling 的时间字段存在无法解析/空值；未回退到随机验证'
                    return [], info
                order = np.argsort(np.asarray(parsed.astype('int64')), kind='stable')
                # 留出首个窗口作为最早训练历史，后续连续窗口依次作为验证集。
                n_splits = min(requested, max(2, n_valid // 4))
                edges = np.linspace(0, n_valid, n_splits + 2, dtype=int)
                splits = []
                for i in range(n_splits):
                    train_end = int(edges[i + 1])
                    valid_end = int(edges[i + 2])
                    tr, vl = order[:train_end], order[train_end:valid_end]
                    if len(tr) and len(vl):
                        splits.append((tr, vl))
                if len(splits) < 2:
                    info['warning'] = 'time_rolling 无法构造至少两个“训练在前、验证在后”的窗口；未回退到随机验证'
                    return [], info
            except Exception as e:
                info['warning'] = f'time_rolling 切分失败：{e}；未回退到随机验证'
                return [], info
        else:  # time_rolling_batch
            if group_values is None or time_values is None:
                info['warning'] = 'time_rolling_batch 需要 _production_batch_id 与真实时间字段；未回退到随机验证'
                return [], info
            try:
                groups = np.asarray(group_values, dtype=object)
                parsed = pd.to_datetime(time_values, errors='coerce', utc=True)
                if bool(parsed.isna().any()):
                    info['warning'] = 'time_rolling_batch 的时间字段存在无法解析/空值；未回退到随机验证'
                    return [], info
                def _missing_group(value):
                    try:
                        return value is None or bool(pd.isna(value)) or not str(value).strip()
                    except (TypeError, ValueError):
                        return value is None or not str(value).strip()
                if len(groups) != n_valid or any(_missing_group(value) for value in groups):
                    info['warning'] = 'time_rolling_batch 的批次字段存在空值或行数不匹配；未回退到随机验证'
                    return [], info
                time_ns = np.asarray(parsed.astype('int64'))
                group_keys = np.asarray([str(value) for value in groups], dtype=object)
                group_windows = []
                for group in sorted(set(group_keys), key=lambda key: (int(np.min(time_ns[group_keys == key])), key)):
                    indices = np.flatnonzero(group_keys == group)
                    group_windows.append((group, int(np.min(time_ns[indices])), int(np.max(time_ns[indices])), indices))
                info['groups'] = len(group_windows)
                if len(group_windows) < 4:
                    info['warning'] = 'time_rolling_batch 至少需要 4 个可排序的生产批次，当前批次不足；未回退到随机验证'
                    return [], info
                n_splits = min(requested, max(2, len(group_windows) // 3))
                edges = np.linspace(2, len(group_windows), n_splits + 1, dtype=int)
                splits = []
                for fold in range(n_splits):
                    selected = group_windows[int(edges[fold]):int(edges[fold + 1])]
                    if not selected:
                        continue
                    validation_start = min(item[1] for item in selected)
                    valid_idx = np.concatenate([item[3] for item in selected])
                    train_groups = [item for item in group_windows if item[2] < validation_start]
                    if not train_groups:
                        continue
                    train_idx = np.concatenate([item[3] for item in train_groups])
                    if int(np.max(time_ns[train_idx])) >= int(np.min(time_ns[valid_idx])):
                        continue
                    if set(group_keys[train_idx]) & set(group_keys[valid_idx]):
                        continue
                    splits.append((train_idx, valid_idx))
                if len(splits) < 2:
                    info['warning'] = 'time_rolling_batch 无法构造至少两个“早期批次训练、后期批次验证”窗口；未回退到随机验证'
                    return [], info
            except Exception as e:
                info['warning'] = f'time_rolling_batch 切分失败：{e}；未回退到随机验证'
                return [], info
        info.update({'used_folds': len(splits), 'available': bool(splits)})
        return splits, info

    def get_versions(self) -> list:
        """获取训练版本历史"""
        with self._lock:
            return list(self._version_log)

    def compute_drift_status(self, context: dict, error_stream=None) -> dict:
        """计算数据漂移状态（独立调用接口）。

        W3-6 扩展：除特征分布标准化新颖度（单点输入距离，非 PSI）外，附带训练期 ADWIN 误差漂移结论
        （error_drift，OOF 残差按行序检测）；调用方可选传 error_stream（按时间序的
        绝对误差数值数组，如执行反馈的 |预测-实际|）做实时误差漂移检测（live_error_drift）。
        """
        if not self._training_ref_stats:
            return {'ok': False, 'error': '尚未训练模型', 'drift': 'unknown'}
        try:
            row = _extract_feature_row(context)
            novelty_scores = {}
            flags = {}
            for col in self._feature_cols:
                ref = self._training_ref_stats.get(col)
                val = row.get(col)
                if ref is None or val is None:
                    continue
                std=ref.get('std'); mean=ref.get('mean')
                if _num_finite(std) is None or std<=0 or _num_finite(mean) is None or _num_finite(val) is None: continue
                z=abs(float(val)-mean)/std
                novelty_scores[col] = round(float(z), 3)
                flags[col] = 'high' if z > 3 else ('medium' if z > 2 else 'low')
            if not novelty_scores: return {'ok':False,'drift':'unknown','reason':'NO_OBSERVED_VARIABLE_SCALE'}
            max_z = max(novelty_scores.values())
            result = {
                'ok': True,
                'metric': 'standardized_novelty',
                'interpretation': 'single_point_relative_to_training_distribution',
                'standardized_novelty_scores': novelty_scores,
                'novelty_flags': flags,
                'overall_novelty': 'high' if max_z > 3 else ('medium' if max_z > 2 else 'low'),
                'high_novelty_features': [k for k, v in flags.items() if v == 'high'],
                'feature_count_checked': len(novelty_scores),
            }
            # W3-6：训练期误差漂移结论（模型元数据随训练固化）
            if self._error_drift:
                result['error_drift'] = self._error_drift
                result['error_drift_detected_targets'] = [
                    t for t, d in self._error_drift.items() if d.get('drift_detected')]
            # W3-6：实时误差流检测（调用方提供按时间序的绝对误差数组）
            if error_stream:
                try:
                    result['live_error_drift'] = detect_error_drift(error_stream)
                except Exception as le:
                    result['live_error_drift'] = {'ok': False, 'error': str(le)}
            return result
        except Exception as e:
            return {'ok': False, 'error': str(e), 'drift': 'unknown'}

# 工智策 · 本地大模型微调操作手册

> **Phase 8 Stage 4 · 8.11**  
> 当前阶段：架构就绪，训练执行等待 GPU 资源  
> 适用场景：积累足够语料后，在有 GPU 的环境（云 GPU / 本地 4090）执行一次微调

---

## 一、前置条件

### 1.1 语料要求（最低门槛）

| 训练类型 | 最低条目 | 推荐条目 | 说明 |
|---------|---------|---------|------|
| SFT（监督微调） | 200 条 | 1000+ 条 | validated=1 的 instruction-response 对 |
| DPO（偏好优化） | 100 对 | 500+ 对 | validated=1 的 chosen/rejected 偏好对 |

**查看当前语料量**：
```bash
npx electron scripts/export-corpus.js
# 查看输出的 corpus_stats.json
```

### 1.2 硬件要求

| GPU | VRAM | 适用模型 | 预计训练时长 |
|-----|------|---------|------------|
| RTX 4090 (本地) | 24 GB | Qwen2.5-14B LoRA | ~4-8h（1000 条） |
| A100 40G (云端) | 40 GB | Qwen2.5-14B 全参 / 32B LoRA | ~2-6h |
| V100 16G (云端) | 16 GB | Qwen2.5-14B LoRA Q4 | ~8-12h |

**推荐**：先在 `14B + LoRA Q4_K_M` 上验证，成功后再考虑 32B。

---

## 二、导出训练数据

```bash
# 在工智策项目根目录执行
npx electron scripts/export-corpus.js ./my_train_data

# 输出文件：
# ./my_train_data/sft_data.jsonl      ← SFT 训练集
# ./my_train_data/dpo_data.jsonl      ← DPO 偏好集
# ./my_train_data/corpus_stats.json   ← 统计摘要
```

**安全检查**（导出后执行）：
```bash
# 确认无原始化学品名泄露（所有条目应已脱敏）
grep -c "甲醇\|乙烯\|丙烯\|催化剂牌号" my_train_data/sft_data.jsonl
# 应输出 0；若有非零值请检查相应条目
```

---

## 三、SFT 监督微调

### 3.1 环境配置

```bash
# 推荐使用 LlamaFactory（支持 Qwen2.5 系列）
pip install llamafactory

# 或从源码安装（最新版）
git clone https://github.com/hiyouga/LLaMA-Factory.git
cd LLaMA-Factory && pip install -e .
```

### 3.2 数据集配置

将 `sft_data.jsonl` 放到 LlamaFactory 的 `data/` 目录，并在 `data/dataset_info.json` 中注册：
```json
{
  "gongzhice_sft": {
    "file_name": "sft_data.jsonl",
    "formatting": "alpaca"
  }
}
```

### 3.3 LoRA 训练命令（Qwen2.5-14B，推荐）

```bash
llamafactory-cli train \
  --stage sft \
  --do_train \
  --model_name_or_path Qwen/Qwen2.5-14B-Instruct \
  --dataset gongzhice_sft \
  --template qwen \
  --finetuning_type lora \
  --lora_target q_proj,v_proj \
  --lora_rank 16 \
  --lora_alpha 32 \
  --lora_dropout 0.05 \
  --output_dir ./output/gongzhice-14b-sft \
  --overwrite_output_dir \
  --per_device_train_batch_size 2 \
  --gradient_accumulation_steps 4 \
  --num_train_epochs 3 \
  --learning_rate 5e-5 \
  --lr_scheduler_type cosine \
  --warmup_ratio 0.1 \
  --fp16 \
  --logging_steps 50 \
  --save_steps 500 \
  --save_total_limit 3 \
  --plot_loss
```

### 3.4 合并 LoRA 权重

```bash
llamafactory-cli export \
  --model_name_or_path Qwen/Qwen2.5-14B-Instruct \
  --adapter_name_or_path ./output/gongzhice-14b-sft \
  --template qwen \
  --finetuning_type lora \
  --export_dir ./output/gongzhice-14b-merged \
  --export_size 4 \
  --export_legacy_format false
```

---

## 四、DPO 偏好优化（可选，在 SFT 之后）

```bash
llamafactory-cli train \
  --stage dpo \
  --do_train \
  --model_name_or_path ./output/gongzhice-14b-merged \
  --dataset gongzhice_dpo \
  --template qwen \
  --finetuning_type lora \
  --lora_rank 8 \
  --output_dir ./output/gongzhice-14b-dpo \
  --num_train_epochs 1 \
  --per_device_train_batch_size 1 \
  --gradient_accumulation_steps 8 \
  --learning_rate 1e-5 \
  --fp16
```

---

## 五、转换为 GGUF 并部署到 Ollama

### 5.1 转换 GGUF（在 llama.cpp 环境中执行）

```bash
# 克隆 llama.cpp
git clone https://github.com/ggerganov/llama.cpp.git
cd llama.cpp && make

# 转换为 GGUF
python convert-hf-to-gguf.py \
  /path/to/gongzhice-14b-merged \
  --outfile gongzhice-14b-q4_k_m.gguf \
  --outtype q4_k_m
```

### 5.2 注册到 Ollama

```bash
# 创建 Modelfile
cat > Modelfile << 'EOF'
FROM /path/to/gongzhice-14b-q4_k_m.gguf
PARAMETER temperature 0.3
PARAMETER top_p 0.9
SYSTEM "你是化工工艺智能决策专家助理，专注于化工过程优化与质量预测。"
EOF

# 创建模型
ollama create gongzhice-14b-v1 -f Modelfile
```

### 5.3 验证模型可用

```bash
ollama run gongzhice-14b-v1 "针状焦生产中，焦化塔温度升高5度对产品CTE的影响？"
```

---

## 六、在工智策主程序中注册微调模型

启动主程序 → 进入「模型接口配置」→ 新增本地 Provider：

| 字段 | 值 |
|------|---|
| 厂商 | Ollama |
| API 地址 | `http://192.168.x.x:11434/v1/chat/completions` |
| 模型名称 | `gongzhice-14b-v1` |
| model_role | `finetuned` |
| is_finetuned | ✓ |
| base_model | `qwen2.5-14b-instruct` |
| finetune_method | `lora` |

然后在「系统设置 → AI 路由策略」中将 `interactive_provider_id` 更新为新注册的微调 Provider ID。

---

## 七、A/B 对照验证

微调上线后，建议通过以下方式对比效果：

1. **编排器路由记录**：在「保密与审计中心」查看 `ai_inference_lineage` 表，对比微调前后的 `trust_score` 变化
2. **Same-task 对照**：使用同一个历史任务，分别切换到微调模型和基础模型，比较建议质量
3. **Few-Shot 替换**：将微调模型的输出作为新的 few-shot 示例，更新 `distillation_corpus`

---

## 八、持续反哺（飞轮）

```
微调模型上线
     ↓
继续用于日常分析（更好的推理）
     ↓
云端调用自动采集语料（8.8）
     ↓
专家验证 → corpus:validate
     ↓
积累更多语料 → 新一轮微调（v2, v3...）
```

---

*文档版本：v1.0 | 创建：2026-05-31 | Phase 8 Stage 4 · 8.11*

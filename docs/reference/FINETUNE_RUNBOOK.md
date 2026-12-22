# 工智策（Cogni-G）本地大模型微调操作手册

> 适用场景：在本地或私有 GPU 环境中，基于工智策导出的已脱敏、已验证蒸馏语料（`distillation_corpus`）执行 LoRA 微调与私有化部署。

---

## 一、前置条件

### 1.1 语料要求

| 训练类型 | 最低条目 | 推荐条目 | 说明 |
|---|---:|---:|---|
| SFT（监督微调） | 200 条 | 1000+ 条 | `validated = 1` 且 `usable_for_sft = 1` 的指令-响应对 |
| DPO（偏好优化） | 100 对 | 500+ 对 | `validated = 1` 且 `usable_for_dpo = 1` 的 chosen/rejected 偏好对 |

在应用「反馈 / 语料管理」界面或通过 `corpus` IPC 接口导出已脱敏训练集（`sft_data.jsonl`、`dpo_data.jsonl`）。

### 1.2 硬件参考

| GPU | 显存 | 适用模型 | 预计训练时长 |
|---|---|---|---|
| RTX 4090（本地） | 24 GB | Qwen2.5-14B LoRA | ~4–8h（1000 条） |
| A100（私有云） | 40 GB | Qwen2.5-14B 全参 / 32B LoRA | ~2–6h |
| V100（私有云） | 16 GB | Qwen2.5-14B LoRA Q4 | ~8–12h |

### 1.3 导出后安全复核

在训练机上复核导出文件，确保不包含原始位号、真实企业名称或未脱敏化学品牌号。

---

## 二、SFT 监督微调（以 LlamaFactory + Qwen2.5-14B 为例）

```bash
pip install llamafactory
```

在 LlamaFactory `data/dataset_info.json` 中注册导出的 `sft_data.jsonl`：

```json
{
  "gongzhice_sft": {
    "file_name": "sft_data.jsonl",
    "formatting": "alpaca"
  }
}
```

启动 LoRA 微调：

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

合并 LoRA 权重：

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

## 三、DPO 偏好优化（可选）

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

## 四、转换为 GGUF 并部署到 Ollama

```bash
python convert-hf-to-gguf.py \
  /path/to/gongzhice-14b-merged \
  --outfile gongzhice-14b-q4_k_m.gguf \
  --outtype q4_k_m

cat > Modelfile << 'EOF'
FROM /path/to/gongzhice-14b-q4_k_m.gguf
PARAMETER temperature 0.3
PARAMETER top_p 0.9
SYSTEM "你是化工工艺智能决策专家助理，专注于化工过程优化与质量预测。"
EOF

ollama create gongzhice-14b-v1 -f Modelfile
```

---

## 五、在工智策中注册微调模型

打开主程序 →「模型接口配置」→ 新增本地 Provider：

| 字段 | 建议值 |
|---|---|
| 厂商 | Ollama |
| API 地址 | `http://<内网推理机地址>:11434/v1/chat/completions` |
| 模型名称 | `gongzhice-14b-v1` |
| `model_role` | `finetuned` |
| `is_finetuned` | 开启 |
| `base_model` | `qwen2.5-14b-instruct` |
| `finetune_method` | `lora` |

注册后在「系统设置 → AI 路由策略」中按需配置路由策略，并通过同任务对照与审计记录验证效果。

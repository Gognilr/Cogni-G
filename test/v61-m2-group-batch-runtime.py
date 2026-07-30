"""V6.1 M2: group_batch runtime fail-closed and no-leak checks."""

import numpy as np
import pandas as pd
import pathlib
import sys
import threading
from sklearn.model_selection import KFold

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "ml"))
from engines.training import TrainingEngine


engine = TrainingEngine.__new__(TrainingEngine)
engine._lock = threading.Lock()

wrong = engine.set_schema(
    ["temperature"],
    ["yield"],
    validation_mode="group_batch",
    validation_group_field="batch_code",
)
assert wrong["ok"] is False

right = engine.set_schema(
    ["temperature"],
    ["yield"],
    validation_mode="group_batch",
    validation_group_field="_production_batch_id",
    validation_folds=3,
)
assert right["ok"] is True

groups = np.asarray(["B1"] * 4 + ["B2"] * 4 + ["B3"] * 4, dtype=object)
splits, info = engine._build_validation_splits(
    np, pd, KFold, len(groups), "group_batch", 3, group_values=groups
)
assert info["available"] is True
assert len(splits) == 3
for train_idx, validation_idx in splits:
    train_groups = {groups[i] for i in train_idx}
    validation_groups = {groups[i] for i in validation_idx}
    assert train_groups.isdisjoint(validation_groups)

missing_groups = np.asarray(["B1"] * 6 + [None] * 6, dtype=object)
missing_splits, missing_info = engine._build_validation_splits(
    np, pd, KFold, len(missing_groups), "group_batch", 3, group_values=missing_groups
)
assert missing_splits == []
assert missing_info["available"] is False
assert "未回退到随机验证" in missing_info["warning"]

print("V6.1 M2 group_batch runtime checks passed")

import csv, math, random, os
from datetime import datetime, timedelta

random.seed(42)

start = datetime(2026, 6, 1, 8, 0, 0)
step = timedelta(minutes=5)
n_rows = 3 * 24 * 12  # 2592 rows

tags = [
    "FI-101", "TI-101", "PI-101",
    "TI-201", "TI-202", "PI-201",
    "TI-301", "TI-302", "FI-301", "LI-301",
    "AI-401", "AI-402",
    "AI-501", "AI-502",
]

base = {
    "FI-101": 48.0,  "TI-101": 502.0, "PI-101": 0.35,
    "TI-201": 445.0, "TI-202": 420.0, "PI-201": 0.18,
    "TI-301": 132.0, "TI-302": 255.0, "FI-301": 22.0, "LI-301": 55.0,
    "AI-401": 0.52,  "AI-402": 0.08,
    "AI-501": 1.82,  "AI-502": 2.13,
}
noise = {
    "FI-101": 0.8,   "TI-101": 3.0,  "PI-101": 0.008,
    "TI-201": 4.0,   "TI-202": 3.5,  "PI-201": 0.006,
    "TI-301": 2.0,   "TI-302": 3.0,  "FI-301": 0.5,  "LI-301": 3.0,
    "AI-401": 0.02,  "AI-402": 0.005,
    "AI-501": 0.05,  "AI-502": 0.008,
}
lab_tags = {"AI-401", "AI-402", "AI-501", "AI-502"}

out_path = r"E:\Cogni-G\test\dcs_seed_wide.csv"
os.makedirs(os.path.dirname(out_path), exist_ok=True)

with open(out_path, "w", newline="", encoding="utf-8-sig") as f:
    writer = csv.writer(f)
    writer.writerow(["Timestamp"] + tags)
    states = {t: base[t] for t in tags}
    for i in range(n_rows):
        ts = (start + step * i).strftime("%Y-%m-%d %H:%M:%S")
        row = [ts]
        for t in tags:
            if t in lab_tags:
                if i % 48 == 0:
                    row.append(round(base[t] + random.gauss(0, noise[t]*0.5), 4))
                else:
                    row.append("")
            else:
                drift = random.gauss(0, noise[t]*0.05)
                states[t] = states[t]*0.98 + base[t]*0.02 + drift
                row.append(round(states[t] + random.gauss(0, noise[t]*0.3), 3))
        writer.writerow(row)

print(f"OK: {out_path}")
print(f"Rows: {n_rows}, Tags: {len(tags)}")

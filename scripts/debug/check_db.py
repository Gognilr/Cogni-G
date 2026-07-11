import sqlite3, os
db_path = os.path.join(os.getenv('APPDATA'), 'chemical-process-decision-client', 'chemical-decision.db')
conn = sqlite3.connect(db_path)
rows = conn.execute("SELECT id, task_code, routing_mode FROM analysis_tasks WHERE task_code LIKE 'TEST_%' ORDER BY id").fetchall()
for r in rows:
    print(r)
conn.close()

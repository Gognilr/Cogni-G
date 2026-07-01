import sqlite3
DB = r"C:\Users\Administrator\AppData\Roaming\chemical-process-decision-client\chemical-decision.db"
py = r"C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe"
db = sqlite3.connect(DB)
db.execute("""
  INSERT INTO app_settings (setting_key, setting_value)
  VALUES (?, ?)
  ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value
""", ("ml_python_path", py))
db.commit()
val = db.execute("SELECT setting_value FROM app_settings WHERE setting_key='ml_python_path'").fetchone()
print("ml_python_path =", val[0])
db.close()

// Keep this side effect first in the entry point, before database or IPC imports.
import { app, dialog } from 'electron';
import { blockedPackagedDebugArgument } from './packaged-debug-policy';
const blocked = blockedPackagedDebugArgument(app.isPackaged, process.argv, name => app.commandLine.hasSwitch(name));
if (blocked) {
  dialog.showErrorBox('调试入口已禁用 / Debugging disabled',
    '正式安装包不允许调试开关，请移除调试参数后重新启动。\nDebugging switches are disabled in this installed application.');
  app.exit(1);
  // app.exit() schedules shutdown; prevent subsequent module evaluation immediately.
  process.exit(1);
}

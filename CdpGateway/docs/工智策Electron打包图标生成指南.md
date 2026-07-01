# **工智策·Electron 打包图标 (.ico/.icns) 生成与配置指南**

| **文档目的** | **解决 Electron 打包时 OS 级别图标（桌面快捷方式、任务栏、安装包）的“套图”生成与绑定** |

| **适用角色** | **前端开发工程师、构建发布工程师** |

| **核心工具** | **electron-icon-builder** |

## **一、 核心释疑：它生成的是“套图”吗？透明吗？**

**是的，它生成的是完整的透明套图！**

在 Windows 中，一个合格的 .ico 文件并不是一张单图，而是一个“图库包”。当你使用 electron-icon-builder 时，只要你的源文件（PNG）背景是透明的，它就会自动为你生成包含以下所有尺寸的透明背景集合，并打包进一个文件里：

* 16 x 16 (窗口左上角极小图标)  
* 24 x 24 / 32 x 32 (任务栏图标)  
* 48 x 48 / 64 x 64 (资源管理器列表图标)  
* 128 x 128 / 256 x 256 (桌面快捷方式、超大图标视图)

## **二、 步骤 1：准备源文件 (Source Image)**

1. 请导出我们设计的 Logo（主程序用绿色渐变，网关用蓝色渐变）。  
2. 格式必须为 **PNG**，背景必须为 **透明 (Transparent)**。  
3. 尺寸必须为 **1024 x 1024**，Logo 主体放在正中央，四周留出约 10%\~15% 的透明安全边距（防止被 Windows 各种形状的底框切掉边缘）。  
4. 将文件命名为 logo.png，存放在项目根目录。

## **三、 步骤 2：把生成指令写入 package.json**

不要每次都去手敲命令。请直接把自动化脚本写入你的 package.json 文件中。

1. **安装工具 (作为开发依赖)**：  
   打开终端执行：  
   npm install electron-icon-builder \--save-dev

2. **追加 Scripts 指令**：  
   打开 package.json，在 "scripts" 块中加入 "build:icon" 指令：  
   {  
     "scripts": {  
       "start": "electron .",  
       "build": "electron-builder",  
       "build:icon": "electron-icon-builder \--input=./logo.png \--output=./assets \--flatten"  
     }  
   }

3. **一键生成套图**：  
   以后任何时候 Logo 有了更新，只需要在终端敲一行代码：  
   npm run build:icon

   **执行结果**：assets/ 文件夹下会瞬间生成透明底的 icon.ico (Win套图)、icon.icns (Mac套图) 和 icon.png (Linux/主进程用)。

## **四、 步骤 3：在打包配置中绑定 (.exe 桌面图标)**

生成后，必须配置 electron-builder，让它在打包 .exe 时把这个图标“烙印”到程序体上。

在 package.json 的 "build" 块中配置：

{  
  "build": {  
    "appId": "com.gongzhice.cdp-gateway",  
    "productName": "工智策",  
    "directories": {  
      "output": "dist",  
      "buildResources": "assets"  
    },  
    "win": {  
      "target": "nsis",  
      "icon": "assets/icon.ico"   // 绑定 Windows 桌面与 exe 的套图  
    },  
    "mac": {  
      "target": "dmg",  
      "icon": "assets/icon.icns"  // 绑定 macOS 的套图  
    },  
    "nsis": {  
      "oneClick": false,  
      "allowToChangeInstallationDirectory": true,  
      "installerIcon": "assets/icon.ico",   // 安装程序(Setup.exe) 的图标  
      "uninstallerIcon": "assets/icon.ico"  // 卸载程序的图标  
    },  
    "files": \[  
      "dist/\*\*/\*",  
      "src/renderer/\*\*/\*",  
      "assets/\*\*/\*"  // ⚠️ 必须确保 assets 文件夹被包含在打包产物中！  
    \]  
  }  
}

## **五、 步骤 4：在主进程中绑定 (运行时的任务栏图标)**

用户双击 .exe 打开软件后，任务栏上显示的图标由主进程 (main.js 或 index.ts) 决定。

import { app, BrowserWindow } from 'electron';  
import \* as path from 'path';

function createWindow() {  
  const mainWindow \= new BrowserWindow({  
    width: 1200,  
    height: 800,  
    // 强制绑定运行时的图标！(Linux 必须使用 .png，Windows 推荐 .png 或 .ico)  
    icon: path.join(\_\_dirname, '../../assets/icon.png'),   
      
    // 隐藏原生标题栏（配合我们自定义的工效学无边框拖拽顶栏）  
    titleBarStyle: 'hidden',  
    titleBarOverlay: false,  
      
    webPreferences: {  
      preload: path.join(\_\_dirname, '../preload/index.js'),  
      contextIsolation: true,  
      nodeIntegration: false,  
    }  
  });

  // ... 加载视图  
}

## **六、 避坑指南：系统托盘 (Tray) 图标**

如果你要在 Windows 右下角的“系统托盘（时间旁边的小图标）”也显示工智策，**绝对不能直接复用 icon.ico**！

由于操作系统的托盘区域很小（通常只有 16x16 像素），而且用户可能使用深色或浅色主题任务栏，强行缩小彩色的 Logo 会糊成一团。

* **正确做法**：让 UI 设计师单独导出一张 **16x16 像素，纯白色（或纯深灰色）、透明底的 PNG 图标**。  
* 命名为 tray-icon.png，放在 assets/ 下。  
* 在主进程代码中调用：const tray \= new Tray(path.join(\_\_dirname, '../../assets/tray-icon.png'))。
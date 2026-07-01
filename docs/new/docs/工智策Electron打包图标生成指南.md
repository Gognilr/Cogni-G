# **工智策·Electron 打包图标 (.ico/.icns) 生成与配置指南**

| 文档目的 | 解决 Electron 打包时 OS 级别图标（桌面快捷方式、任务栏、安装包）的生成与绑定 |
| :---- | :---- |
| **适用角色** | **前端开发工程师、构建发布工程师** |
| **核心工具** | **electron-icon-builder** |

在 Electron 应用中，网页内使用的 SVG 无法直接作为操作系统的外壳图标。Windows 资源管理器需要 .ico 格式（包含 16x16 到 256x256 的多尺寸集合），macOS 需要 .icns 格式。

本指南将指导你如何用**一条命令**，自动完成所有格式和尺寸的转换与应用。

## **步骤一：准备源文件 (Source Image)**

1. 请准备一张基于我们设计的“六边形苯环”Logo 的**高分辨率 PNG 图片**（建议尺寸 1024 x 1024），背景必须为**透明 (Transparent)**。  
2. 将该文件命名为 logo.png。  
3. 将 logo.png 放置在项目根目录（即 package.json 所在的目录）。

## **步骤二：使用 electron-icon-builder 一键生成**

我们不需要手动去拼凑各个尺寸的图标，直接使用开源的构建工具自动生成。

1. **在项目根目录打开终端 (Terminal)**。  
2. **全局安装转换工具**（如果你尚未安装）：  
   npm install \-g electron-icon-builder

3. **执行一键构建命令**：  
   electron-icon-builder \--input=logo.png \--output=./assets \--flatten

**✅ 执行结果：**

执行完毕后，你的项目 assets/ 文件夹下会自动生成以下文件：

* icon.ico (供 Windows 使用)  
* icon.icns (供 macOS 使用)  
* icon.png (256x256，供 Linux 或主进程运行时使用)

*(注：生成完毕后，根目录的 logo.png 源文件即可删除，后续只使用 assets/ 里的编译产物。)*

## **步骤三：在 package.json 中绑定打包配置**

图标生成后，必须告诉 electron-builder 在打包 .exe 或 .dmg 时使用它们。

打开项目根目录的 package.json，找到 "build" 配置块，进行如下修改：

{  
  "build": {  
    "appId": "com.gongzhice.cdp-gateway",  
    "productName": "工智策",  
    "directories": {  
      "output": "dist",  
      "buildResources": "assets"  // 指定构建资源的读取目录  
    },  
    "win": {  
      "target": "nsis",  
      "icon": "assets/icon.ico"   // 绑定 Windows 快捷方式及 exe 图标  
    },  
    "mac": {  
      "target": "dmg",  
      "icon": "assets/icon.icns"  // 绑定 macOS 应用程序图标  
    },  
    "nsis": {  
      "oneClick": false,  
      "allowToChangeInstallationDirectory": true,  
      "installerIcon": "assets/icon.ico",   // 绑定 Windows 安装程序图标  
      "uninstallerIcon": "assets/icon.ico"  // 绑定 Windows 卸载程序图标  
    },  
    "files": \[  
      "dist/\*\*/\*",  
      "src/renderer/\*\*/\*",  
      "assets/\*\*/\*"  // 务必确保 assets 文件夹被包含在打包产物中  
    \]  
  }  
}

## **步骤四：在主进程中绑定运行时图标 (Runtime Icon)**

为了确保用户双击打开软件后，Windows 任务栏或 Linux Dock 上显示的不是 Electron 默认的图标，我们需要在主进程代码中进行显式声明。

打开主进程文件（如 src/main/index.ts 或 src/main/main.js），在创建 BrowserWindow 实例时引入 icon 属性：

import { app, BrowserWindow } from 'electron';  
import \* as path from 'path';

function createWindow() {  
  const mainWindow \= new BrowserWindow({  
    width: 1200,  
    height: 800,  
    // 强制绑定窗口和任务栏运行时图标  
    // 注意路径：根据你编译后的实际相对路径指向 assets/icon.png 或 assets/icon.ico  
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

  // 加载视图逻辑...  
}

app.whenReady().then(() \=\> {  
  createWindow();  
});

## **🛠️ 常见问题排雷 (Troubleshooting)**

1. **Windows 桌面快捷方式图标没更新？**  
   * **原因**：Windows 操作系统有顽固的图标缓存机制（Icon Cache）。  
   * **解决**：这通常不是你打包失败了。你可以尝试将生成的 .exe 重命名，或者清理 Windows 图标缓存，或者在一台全新的电脑上安装测试。  
2. **托盘图标 (Tray Icon) 模糊或看不清？**  
   * **原因**：深/浅色任务栏背景导致的对比度不足。  
   * **解决**：如果你使用了 Tray 模块，**不要**复用 icon.ico。请单独设计一张 16x16 或 32x32 的纯白或纯消光灰的单色透明 PNG，专门用作 Tray 实例化。
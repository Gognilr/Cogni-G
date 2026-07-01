# **工智策 (Cogni-G) 图标源码与全端集成规范**

| 文档目的 | 提供 Logo 核心源码、开发集成代码及打包规范 |
| :---- | :---- |
| **视觉基调** | **工业绿 (主体) \+ 橘黄 (核心)** |
| **核心优势** | 纯代码绘制，0 图片体积，100% 离线完美渲染，无限抗锯齿 |

## **一、 核心矢量源码 (Raw SVG Code)**

这是工智策最新版 (绿 \+ 橘黄) 的原生 SVG 源码。大小仅 500 Bytes。

请将其保存为 logo.svg，或直接以内联形式 (Inline SVG) 嵌入到 HTML/Vue/React 组件中。

\<svg xmlns="\[http://www.w3.org/2000/svg\](http://www.w3.org/2000/svg)" viewBox="0 0 120 120" width="100%" height="100%"\>  
  \<defs\>  
    \<\!-- 工业绿渐变定义 \--\>  
    \<linearGradient id="grad-cogni-green" x1="0%" y1="0%" x2="100%" y2="100%"\>  
      \<stop offset="0%" stop-color="\#10B981" /\>  
      \<stop offset="100%" stop-color="\#059669" /\>  
    \</linearGradient\>  
  \</defs\>  
    
  \<\!-- 外部一笔画六边形拓扑网 \--\>  
  \<path   
    d="M 96.4 39 L 60 18 L 23.6 39 L 23.6 81 L 60 102 L 96.4 81 L 78.2 70.5"   
    fill="none"   
    stroke="url(\#grad-cogni-green)"   
    stroke-width="14"   
    stroke-linecap="round"   
    stroke-linejoin="round"   
  /\>  
    
  \<\!-- 核心决策焦点 (橘黄) \--\>  
  \<circle cx="56" cy="60" r="9.5" fill="\#F59E0B" /\>  
\</svg\>

## **二、 前端 CSS 变量与微动效集成 (Frontend Integration)**

在 Web 端或 Electron 渲染进程中，如果你需要为其增加高科技的发光效果 (Glow) 和悬停微动效，请在 styles.css 中注入以下代码：

/\* 1\. Logo 全局颜色与发光变量 \*/  
:root {  
  \--logo-core-color: \#F59E0B; /\* 橘黄 \*/  
  \--logo-glow-effect: drop-shadow(0 0 12px rgba(16, 185, 129, 0.4)); /\* 绿光 \*/  
}

/\* 2\. Logo 容器与 SVG 样式 \*/  
.cogni-logo-container {  
  display: inline-flex;  
  align-items: center;  
  justify-content: center;  
  filter: var(--logo-glow-effect);  
  transition: transform 0.3s cubic-bezier(0.25, 1, 0.5, 1);  
}

/\* 悬停时轻微放大并增加亮度 \*/  
.cogni-logo-container:hover {  
  transform: scale(1.05);  
  filter: drop-shadow(0 0 16px rgba(245, 158, 11, 0.5)); /\* 悬停时透出橘黄光晕 \*/  
}

.cogni-logo-path {  
  transition: stroke 0.3s ease;  
}

## **三、 桌面端打包生成规范 (Electron Build Guide)**

如果系统需要打包为 Windows .exe，需要借助开源库自动生成 .ico 和 .icns 操作系统外壳图标。

### **步骤 1：自动构建配置**

在项目根目录运行安装指令：

npm install electron-icon-builder \--save-dev

在 package.json 中的 scripts 里追加生成指令：

"scripts": {  
  "build:icon": "electron-icon-builder \--input=./logo.svg \--output=./assets \--flatten"  
}

### **步骤 2：在 package.json 绑定构建资产**

确保 electron-builder 在打包时能够读取生成的 ICO 资产：

"build": {  
  "appId": "com.gongzhice.gateway",  
  "productName": "工智策",  
  "directories": {  
    "buildResources": "assets"  
  },  
  "win": {  
    "target": "nsis",  
    "icon": "assets/icon.ico"  
  }  
}

### **步骤 3：在主进程 (main.js) 中绑定任务栏图标**

const { app, BrowserWindow } \= require('electron');  
const path \= require('path');

function createWindow() {  
  const mainWindow \= new BrowserWindow({  
    width: 1200,  
    height: 800,  
    icon: path.join(\_\_dirname, '../../assets/icon.png'), // 强制绑定任务栏高精图标  
    titleBarStyle: 'hidden' // 隐藏原生系统横条  
  });  
}  

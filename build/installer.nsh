; ============================================================================
; 工智策 · NSIS 自定义安装/卸载脚本（V6.6 R66）
;
; 只做一件事：**卸载时给一个「同时删除全部用户数据」的复选框，默认不勾**。
;
; 为什么需要它：卸载器默认只删安装目录，用户数据一个字节都不动。实测一台用过的机器
; 会留下 202 MB 主库 + 最多约 1 GB 滚动快照 + ML 模型 + superseded 封存目录，
; 卸载完还占着 1.2 GB 以上，而且"重装一次回到干净状态"没有正规途径。
;
; 三条设计约束（都是有具体理由的，改之前先读）：
;
;   1. **默认不勾选。** 本脚本被正式发布包共用，正式包面对的是真实客户数据。
;      默认删 = 一次误操作就没了，且不可撤销。必须由人主动勾。
;
;   2. **数据目录不一定在 $APPDATA\${PRODUCT_NAME}。** V6.4 A2 允许把数据目录搬到别的盘。
;      只删默认目录的话，真实数据（可能几百 GB）原封不动留着，而用户以为删干净了——
;      **比不删更糟**。所以先读应用每次启动写下的 uninstall-data-dir.txt（纯文本一行绝对路径），
;      拿到真正生效的目录。读不到才退回只删默认目录。
;
;   3. **文案不能写「彻底删除」。** perMachine=false，卸载只以当前 Windows 用户身份运行，
;      删得到的只有这个用户的 %APPDATA%。同一台机器上别的账户用过本产品的话，那份数据还在。
;
; electron-builder 的钩子：customUnWelcomePage 取代默认卸载欢迎页（复选框放这儿），
; customUnInstall 在卸载段里执行（读复选框状态并真正删）。
; ============================================================================

; ⚠ 必须用 BUILD_UNINSTALLER 圈起来。NSIS 分两遍编译（安装器一遍、卸载器一遍），
;   安装器那一遍不会插入下面两个 un* 宏，变量就成了"声明了但没人用"，
;   makensis 报 `warning 6001: Variable ... not referenced or never set`，
;   而 electron-builder 把 NSIS warning 当 error，整包构建直接失败（实测过一次）。
!ifdef BUILD_UNINSTALLER
Var GzcWipeCheckbox
Var GzcWipeChoice      ; "1" = 用户勾了；其余一律当作不删
!endif

; ── 卸载欢迎页：说明 + 复选框 ────────────────────────────────────────────────
;
; ⚠ 两个 Function **必须写在宏体内部**，不能放在文件作用域。
;   electron-builder 把本文件 include 在 `MUI2.nsh` **之前**，而文件作用域的 Function
;   在 include 当时就要解析——那时 nsDialogs / MUI 的宏都还不存在，`makensis` 直接
;   报 `!include: error in script ... on line NN` 整个打包失败（实测过一次）。
;   宏体则是"插入时"才解析，而 customUnWelcomePage 的插入点在 MUI2 之后，一切可用。
!macro customUnWelcomePage
  UninstPage custom un.GzcWipePageCreate un.GzcWipePageLeave

Function un.GzcWipePageCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 48u "即将卸载 ${PRODUCT_NAME}。$\r$\n$\r$\n默认只删除程序本身，你的数据库、快照、ML 模型与日志会保留在数据目录中，重新安装后仍然可用。"
  Pop $1

  ${NSD_CreateCheckbox} 0 56u 100% 12u "同时删除全部用户数据（不可恢复）"
  Pop $GzcWipeCheckbox
  ; 默认不勾：本脚本正式包共用，删除不可撤销，必须由人主动选择。
  ${NSD_SetState} $GzcWipeCheckbox ${BST_UNCHECKED}

  ${NSD_CreateLabel} 12u 70u 100% 56u "勾选后将删除：数据库（含归档库）、db-snapshots 健康快照池、ml\models 模型目录、superseded 封存目录、日志，以及数据目录配置。$\r$\n$\r$\n注意：只会删除当前 Windows 用户的数据。这台机器上其他账户使用本产品产生的数据不受影响。"
  Pop $2

  nsDialogs::Show
FunctionEnd

Function un.GzcWipePageLeave
  ${NSD_GetState} $GzcWipeCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $GzcWipeChoice "1"
  ${Else}
    StrCpy $GzcWipeChoice "0"
  ${EndIf}
FunctionEnd
!macroend

; ── 初始化 + 静默卸载开关 ────────────────────────────────────────────────────
;
; 默认恒为 "0"：静默卸载（/S）根本不显示那个页面，`$GzcWipeChoice` 若不显式初始化就是
; 空串——空串不等于 "1"，行为上已经是保留数据，但**依赖"恰好不等于"是脆的**，显式写死。
;
; 要在无人值守场景下删数据，用环境变量 `COGNIG_UNINSTALL_DELETE_DATA=1`。
; 用环境变量而不是命令行参数，是因为解析命令行要 FileFunc.nsh 的 `${un.GetOptions}`
; （还得先 `!insertmacro un.GetOptions` 展开 un 变体），而 `ReadEnvStr` 是内建指令、零依赖。
; 这也让"删 / 不删"两条分支都能被自动化实测，不必靠人去点那个复选框。
!macro customUnInit
  StrCpy $GzcWipeChoice "0"
  ; 覆盖升级会静默调用旧卸载器。继承的环境变量不能代替这一次卸载确认。
  ${if} ${Silent}
  ${andifnot} ${isUpdated}
    ReadEnvStr $R9 "COGNIG_UNINSTALL_DELETE_DATA"
    ${if} $R9 == "1"
      StrCpy $GzcWipeChoice "1"
      DetailPrint "COGNIG_UNINSTALL_DELETE_DATA=1：将删除用户数据"
    ${endif}
  ${endif}
!macroend

; ── 真正执行删除 ────────────────────────────────────────────────────────────
!macro customUnInstall
  ${if} $GzcWipeChoice == "1"
  ${andifnot} ${isUpdated}
    DetailPrint "正在删除用户数据……"

    ; ① 先按提示文件找到**真正生效**的数据目录（A2 可能把它搬到了别的盘）。
    ;    提示文件由应用每次启动重写，内容就是一行绝对路径，不需要解析 JSON。
    StrCpy $R0 ""
    ${if} ${FileExists} "$APPDATA\${PRODUCT_NAME}\uninstall-data-dir.txt"
      ClearErrors
      FileOpen $R1 "$APPDATA\${PRODUCT_NAME}\uninstall-data-dir.txt" r
      ${ifnot} ${errors}
        FileReadUTF16LE $R1 $R0
        FileClose $R1
        ; 去掉尾部 CR/LF。**不能用 ${un.TrimNewLines}**：那是 TextFunc.nsh 的宏，
        ; 而 electron-builder 的模板没有 !include TextFunc.nsh，用了直接编译不过。
        GzcTrimHintTail:
          StrCpy $R2 $R0 1 -1
          ${if} $R2 == "$\r"
          ${orif} $R2 == "$\n"
            StrCpy $R0 $R0 -1
            Goto GzcTrimHintTail
          ${endif}
      ${endif}
    ${endif}

    ; ② 只删除已规范化且含工智策主库的目录，拒绝根目录和用户主目录。
    ${if} $R0 != ""
    ${andif} $R0 != "$APPDATA\${PRODUCT_NAME}"
      ClearErrors
      GetFullPathName $R2 "$R0"
      ${ifnot} ${errors}
      ${andif} $R2 == $R0
        ${GetRoot} "$R0" $R3
        ReadEnvStr $R4 "USERPROFILE"
        ${if} $R3 != ""
        ${andif} $R4 != ""
        ${andif} $R0 != "$R3"
        ${andif} $R0 != "$R3\"
        ${andif} $R0 != "$R4"
        ${andif} $R0 != "$R4\"
        ${andif} ${FileExists} "$R0\chemical-decision.db"
          DetailPrint "删除已重定向的数据目录：$R0"
          RMDir /r "$R0"
        ${endif}
      ${endif}
    ${endif}

    ; ③ 默认数据目录（含指针文件、提示文件、日志）。
    ${if} ${FileExists} "$APPDATA\${PRODUCT_NAME}\*.*"
      DetailPrint "删除数据目录：$APPDATA\${PRODUCT_NAME}"
      RMDir /r "$APPDATA\${PRODUCT_NAME}"
    ${endif}

    ; ④ V6.4 A1 改名之前的旧 userData 目录。搬迁后它通常只剩 Chromium 缓存残留，
    ;    rmdir 删不掉所以一直留着——既然用户选了清数据，一并收走。
    ${if} ${FileExists} "$APPDATA\${APP_PACKAGE_NAME}\*.*"
      DetailPrint "删除改名前的旧数据目录：$APPDATA\${APP_PACKAGE_NAME}"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    ${endif}

    DetailPrint "已执行用户数据清理。未通过校验或被占用的数据可能保留，请核对原数据目录。"
  ${else}
    DetailPrint "保留用户数据（未勾选删除）。"
  ${endif}
!macroend

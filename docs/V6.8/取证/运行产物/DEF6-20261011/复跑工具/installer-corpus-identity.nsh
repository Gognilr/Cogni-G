; Functional build only. Preserve the shared uninstaller unchanged.
!include "E:\GitHub\Cogni-G\build\installer.nsh"
!ifndef BUILD_UNINSTALLER
!macro customInstall
  ; Native File restores the verified corpus's timestamp; archive plugins do not.
  SetDateSave on
  SetOverwrite on
  SetOutPath "$INSTDIR\resources\seed-db"
  File /oname=chemical-decision.db "E:\GitHub\Cogni-G\release\win-unpacked\resources\seed-db\chemical-decision.db"
  SetOutPath "$INSTDIR"
!macroend
!endif

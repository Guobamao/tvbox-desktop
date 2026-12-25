; Tauri 2 NSIS installer hooks for TVBox Desktop
; Preserves portable `$INSTDIR\data\` across upgrades and defaults to keeping it on manual uninstall.

!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\data\*.*"
    InitPluginsDir
    CreateDirectory "$PLUGINSDIR\tvbox-data-backup"
    ${If} ${FileExists} "$INSTDIR\data\*.json"
      CopyFiles /SILENT "$INSTDIR\data\*.json" "$PLUGINSDIR\tvbox-data-backup"
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\data\spiders\*.*"
      CreateDirectory "$PLUGINSDIR\tvbox-data-backup\spiders"
      CopyFiles /SILENT "$INSTDIR\data\spiders\*.*" "$PLUGINSDIR\tvbox-data-backup\spiders"
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\data\presets\*.*"
      CreateDirectory "$PLUGINSDIR\tvbox-data-backup\presets"
      CopyFiles /SILENT "$INSTDIR\data\presets\*.*" "$PLUGINSDIR\tvbox-data-backup\presets"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} ${FileExists} "$PLUGINSDIR\tvbox-data-backup\*.*"
    ${IfNot} ${FileExists} "$INSTDIR\data\*.json"
      CreateDirectory "$INSTDIR\data"
      CopyFiles /SILENT "$PLUGINSDIR\tvbox-data-backup\*.*" "$INSTDIR\data"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Skip prompt during automatic/in-place updates ($UpdateMode == 1)
  ${If} $UpdateMode != 1
    ${If} ${FileExists} "$INSTDIR\data\*.*"
      ${IfNot} ${Silent}
        MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "是否同时删除用户数据？$\r$\n选择「否」将保留您的数据。" IDYES _tvbox_del_data IDNO _tvbox_keep_data
        _tvbox_del_data:
          RMDir /r "$INSTDIR\data"
        _tvbox_keep_data:
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

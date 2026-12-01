; Compatibility handoff for installs of the last Electron release line.
; electron-updater starts the downloaded installer as:
;   <setup.exe> --updated /S --force-run
; Tauri's stock NSIS installer does not know --force-run and otherwise installs
; to its own default per-user directory. The Electron install location is kept
; in electron-builder's deterministic GUID registry key; fall back to the
; default electron-builder per-user path for the scoped @modus/desktop package
; when that key is absent.
!macro NSIS_HOOK_PREINSTALL
  ${GetOptions} $CMDLINE "--force-run" $0
  ${IfNot} ${Errors}
    StrCpy $0 ""
    ReadRegStr $0 HKCU "Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019" "InstallLocation"
    ${If} $0 == ""
      ReadRegStr $0 HKLM "Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019" "InstallLocation"
    ${EndIf}
    ${If} $0 == ""
      StrCpy $0 "$LOCALAPPDATA\Programs\@modusdesktop"
    ${EndIf}
    StrCpy $INSTDIR $0
    SetOutPath $INSTDIR
  ${EndIf}
!macroend

; The stock Tauri installer relaunches only for its own /R flag. The Electron
; handoff passes --force-run instead, so start the newly installed binary after
; files, registry entries and shortcuts have been written.
!macro NSIS_HOOK_POSTINSTALL
  ${GetOptions} $CMDLINE "--force-run" $0
  ${IfNot} ${Errors}
    ; Remove the superseded Electron registration so Apps & Features keeps only
    ; the Tauri entry written by this installer. Its uninstaller must not run
    ; after the handoff because it would remove the migrated install directory.
    Delete "$INSTDIR\Uninstall Modus.exe"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    DeleteRegKey HKCU "Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    DeleteRegKey HKLM "Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
  ${EndIf}
!macroend

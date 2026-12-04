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
  ; app.exe belongs only to pre-rename Tauri payloads and is never part of
  ; the modus.exe payload. Remove it for both updater and Electron-handoff
  ; install paths; the filename cannot collide with modus.exe.
  Delete /REBOOTOK "$INSTDIR\app.exe"
  ${GetOptions} $CMDLINE "--force-run" $0
  ${IfNot} ${Errors}
    ; Remove the superseded Electron registration so Apps & Features keeps only
    ; the Tauri entry written by this installer. Its uninstaller must not run
    ; after the handoff because it would remove the migrated install directory.
    Delete /REBOOTOK "$INSTDIR\Uninstall Modus.exe"

    ; Remove only the old Electron runtime payload. On Windows the Tauri
    ; resource dir is the install root, so the root bin/sidecar/
    ; renderer/skills/licenses trees are current payload. $INSTDIR\resources
    ; is the legacy electron-builder tree; overlapping names under it are not
    ; the Tauri copies and are enumerated explicitly below. The old Electron
    ; Modus.exe is overwritten by modus.exe on the case-insensitive Windows
    ; filesystem and must not be deleted here: Delete is case-insensitive too
    ; and would remove the newly installed executable.
    Delete /REBOOTOK "$INSTDIR\chrome_100_percent.pak"
    Delete /REBOOTOK "$INSTDIR\chrome_200_percent.pak"
    Delete /REBOOTOK "$INSTDIR\resources.pak"
    Delete /REBOOTOK "$INSTDIR\icudtl.dat"
    Delete /REBOOTOK "$INSTDIR\snapshot_blob.bin"
    Delete /REBOOTOK "$INSTDIR\v8_context_snapshot.bin"
    Delete /REBOOTOK "$INSTDIR\d3dcompiler_47.dll"
    Delete /REBOOTOK "$INSTDIR\dxcompiler.dll"
    Delete /REBOOTOK "$INSTDIR\dxil.dll"
    Delete /REBOOTOK "$INSTDIR\ffmpeg.dll"
    Delete /REBOOTOK "$INSTDIR\libEGL.dll"
    Delete /REBOOTOK "$INSTDIR\libGLESv2.dll"
    Delete /REBOOTOK "$INSTDIR\vk_swiftshader.dll"
    Delete /REBOOTOK "$INSTDIR\vk_swiftshader_icd.json"
    Delete /REBOOTOK "$INSTDIR\vulkan-1.dll"
    Delete /REBOOTOK "$INSTDIR\LICENSE.electron.txt"
    Delete /REBOOTOK "$INSTDIR\LICENSES.chromium.html"
    Delete /REBOOTOK "$INSTDIR\version"
    RMDir /r /REBOOTOK "$INSTDIR\locales"
    RMDir /r /REBOOTOK "$INSTDIR\swiftshader"
    Delete /REBOOTOK "$INSTDIR\resources\app.asar"
    Delete /REBOOTOK "$INSTDIR\resources\default_app.asar"
    Delete /REBOOTOK "$INSTDIR\resources\app-update.yml"
    Delete /REBOOTOK "$INSTDIR\resources\elevate.exe"
    Delete /REBOOTOK "$INSTDIR\resources\icon.png"
    Delete /REBOOTOK "$INSTDIR\resources\LICENSE"
    Delete /REBOOTOK "$INSTDIR\resources\THIRD_PARTY_NOTICES.md"
    RMDir /r /REBOOTOK "$INSTDIR\resources\app.asar.unpacked"
    RMDir /r /REBOOTOK "$INSTDIR\resources\app"
    RMDir /r /REBOOTOK "$INSTDIR\resources\bin"
    RMDir /r /REBOOTOK "$INSTDIR\resources\skills"
    RMDir /r /REBOOTOK "$INSTDIR\resources\licenses"
    ; Remove the legacy resources directory itself only when every known entry
    ; above was already removed; unexpected files keep the directory in place.
    RMDir "$INSTDIR\resources"

    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    DeleteRegKey HKCU "Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    DeleteRegKey HKLM "Software\c3f4e9e1-0c0f-562d-b301-a44ff0907019"
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
  ${EndIf}
!macroend

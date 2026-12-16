; Beluga's additions to Tauri's NSIS installer (tauri.windows.conf.json installerHooks).
; Tauri includes this file near the top of its template, so the attributes below apply to every page.

; A progress bar and one line of status, not a scrolling list of files.
ShowInstDetails nevershow
ShowUninstDetails nevershow

; The engine ships as one archive (scripts/build-sidecar.mjs): NSIS copying its 14,000 small files one
; by one made the install slow. Windows' own tar (Windows 10 1803 and later) unpacks it here instead.
!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Unpacking Beluga..."
  ; An older version's engine goes first, so no file it had and this one doesn't is left behind.
  RMDir /r "$INSTDIR\daemon"
  ; The installer is 32-bit: without this, System32 would point at SysWOW64.
  ${DisableX64FSRedirection}
  nsExec::Exec '"$SYSDIR\tar.exe" -xf "$INSTDIR\daemon.tar" -C "$INSTDIR"'
  Pop $0
  ${EnableX64FSRedirection}
  Delete "$INSTDIR\daemon.tar"
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "Beluga couldn't unpack its files (tar: $0). Please close Beluga and run the installer again." /SD IDOK
    Abort
  ${EndIf}
!macroend

; Tauri's uninstaller removes only the files it copied: the unpacked engine is ours to remove.
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\daemon"
  RMDir "$INSTDIR"
!macroend

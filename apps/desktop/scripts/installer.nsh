!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ShowWindow $HWNDPARENT ${SW_HIDE}
      ${if} ${isUpdated}
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --updated'
      ${else}
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      ${endif}
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !insertmacro MUI_PAGE_FINISH
!macroend

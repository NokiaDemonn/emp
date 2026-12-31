The build script stages the production browser assets under web/dist in an
isolated build folder. This placeholder lets source-only Go tests compile
without a browser build. The helper refuses to share if the UI is missing.

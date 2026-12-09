// ssh2 loads cpu-features inside a try/catch to tune its cipher order. Throwing
// here makes it fall back to its defaults, without a native build for Electron.
throw new Error('cpu-features is not bundled with ShellCraft')

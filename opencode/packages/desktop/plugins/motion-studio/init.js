// Built-in Motion Studio panel for OpenCode (Rune) Desktop.
// Connects to a local Motion Studio repo via fixed-argv `Process.RunAsync` (no shell) and
// checks the optional loopback runtime (`http://127.0.0.1:47831/health`). Never reads or stores secrets.

const plugin = require("@opencode/plugin");

const DEFAULT_RUNTIME_URL = "http://127.0.0.1:47831";
const MCP_SERVERS = Object.freeze([
    { name: "motion-studio", role: "IR, routing, HyperFrames, QA, repair, delivery (41 tools)" },
    { name: "effectcraft", role: "Official Storytold EffectCraft MCP (auto --headless)" },
    { name: "motion-studio-effectcraft", role: "Governed EffectCraft MCP (25 tools)" },
    { name: "filmcraft", role: "Official Storytold FilmCraft MCP (auto --headless)" },
    { name: "motion-studio-filmcraft", role: "Governed FilmCraft MCP (28 tools)" },
]);

function isLoopbackUrl(raw) {
    return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?(?:\/.*)?$/i.test(String(raw || "").trim());
}

function joinScript(root, rel) {
    const clean = String(root || "").replace(/[\\/]+$/, "");
    const sep = clean.includes("\\") ? "\\" : "/";
    return clean + sep + rel.split("/").join(sep);
}

function buildMcpSnippet(root) {
    const install = root ? String(root).replace(/[\\/]+$/, "").replace(/\\/g, "/") : "<MOTION_STUDIO_INSTALL>";
    const servers = {
        "motion-studio": {
            type: "local",
            command: ["node", `${install}/scripts/mcp-launcher.mjs`],
        },
        effectcraft: {
            type: "local",
            command: ["node", `${install}/scripts/craft-mcp-launcher.mjs`, "effectcraft"],
        },
        "motion-studio-effectcraft": {
            type: "local",
            command: ["node", `${install}/scripts/craft-studio-mcp-launcher.mjs`, "effectcraft"],
        },
        filmcraft: {
            type: "local",
            command: ["node", `${install}/scripts/craft-mcp-launcher.mjs`, "filmcraft"],
        },
        "motion-studio-filmcraft": {
            type: "local",
            command: ["node", `${install}/scripts/craft-studio-mcp-launcher.mjs`, "filmcraft"],
        },
    };
    return JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: { servers } }, null, 2);
}

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Layout = ctx.GetService("Layout");
    const Store = ctx.GetService("Store");
    const Process = ctx.GetService("Process");
    const Http = ctx.GetService("Http");
    const System = ctx.GetService("System");
    const Toast = ctx.GetService("Toast");
    const Sessions = ctx.GetService("Sessions");

    const config = Store.Value("config", {
        repoPath: "",
        runtimeUrl: DEFAULT_RUNTIME_URL,
    });
    const changed = ctx.CreateSignal();
    const state = {
        doctorLoading: false,
        doctor: null,
        doctorError: "",
        runtimeLoading: false,
        runtimeOk: null,
        runtimeDetail: "",
    };

    function activeDirectory() {
        try {
            const session = Sessions.Routed();
            if (session && session.location && session.location.directory) {
                return String(session.location.directory);
            }
        } catch {}
        return "";
    }

    function resolvedRepoPath() {
        const saved = config.Get();
        if (saved && saved.repoPath) return String(saved.repoPath);
        return activeDirectory();
    }

    function resolvedRuntimeUrl() {
        const saved = config.Get();
        const url = saved && saved.runtimeUrl ? String(saved.runtimeUrl).trim() : DEFAULT_RUNTIME_URL;
        return url.replace(/\/+$/, "");
    }

    function setRepoPath(dir) {
        const saved = config.Get() || {};
        config.Set({ repoPath: String(dir || "").trim(), runtimeUrl: saved.runtimeUrl || DEFAULT_RUNTIME_URL });
        changed.Fire();
    }

    async function runDoctor() {
        if (state.doctorLoading) return;
        const root = resolvedRepoPath();
        if (!root) {
            state.doctorError = I18n.T("noActivePath");
            Toast.Error(state.doctorError);
            changed.Fire();
            return;
        }
        state.doctorLoading = true;
        state.doctorError = "";
        changed.Fire();
        try {
            const out = await Process.RunAsync({
                program: "node",
                args: [joinScript(root, "scripts/doctor.mjs")],
                cwd: root,
                timeout: 30,
            });
            if (!out || !out.stdout || !out.stdout.trim()) {
                const detail = (out && (out.error || out.stderr)) || `exit ${out ? out.code : "?"}`;
                state.doctor = null;
                state.doctorError = String(detail).trim().slice(0, 300);
                Toast.Error(I18n.T("doctorFailed", { reason: state.doctorError }));
            } else {
                const parsed = JSON.parse(out.stdout);
                state.doctor = parsed;
                state.doctorError = "";
                if (!config.Get().repoPath) setRepoPath(root);
                Toast.Show({ title: I18n.T("doctorDone"), variant: out.ok ? "success" : "default" });
            }
        } catch (err) {
            state.doctor = null;
            state.doctorError = String((err && err.message) || err).slice(0, 300);
            Toast.Show({ message: I18n.T("doctorFailed", { reason: state.doctorError }), variant: "error" });
        } finally {
            state.doctorLoading = false;
            changed.Fire();
        }
    }

    async function checkRuntime() {
        if (state.runtimeLoading) return;
        const url = resolvedRuntimeUrl();
        if (!isLoopbackUrl(url)) {
            state.runtimeOk = false;
            state.runtimeDetail = I18n.T("loopbackOnly");
            Toast.Error(state.runtimeDetail);
            changed.Fire();
            return;
        }
        state.runtimeLoading = true;
        changed.Fire();
        try {
            const res = await Http.FetchAsync({ url: `${url}/health`, method: "GET", timeout: 5 });
            const ok = Boolean(res && res.ok && res.json && res.json.ok);
            state.runtimeOk = ok;
            state.runtimeDetail = ok ? I18n.T("runtimeOnline", { url }) : I18n.T("runtimeOffline", { url });
            Toast.Show({ title: ok ? I18n.T("runtimeOkToast") : I18n.T("runtimeErrToast"), variant: ok ? "success" : "default" });
        } catch {
            state.runtimeOk = false;
            state.runtimeDetail = I18n.T("runtimeOffline", { url });
        } finally {
            state.runtimeLoading = false;
            changed.Fire();
        }
    }

    function openSettingsUi() {
        const url = resolvedRuntimeUrl();
        if (!isLoopbackUrl(url)) {
            Toast.Error(I18n.T("loopbackOnly"));
            return;
        }
        System.OpenExternal(`${url}/settings`);
    }

    function copyMcpConfig() {
        System.CopyText(buildMcpSnippet(resolvedRepoPath()));
        Toast.Success(I18n.T("mcpCopied"));
    }

    function useActiveWorkspace() {
        const dir = activeDirectory();
        if (!dir) {
            Toast.Error(I18n.T("noActivePath"));
            return;
        }
        setRepoPath(dir);
        Toast.Success(I18n.T("pathSaved"));
    }

    function openDocs() {
        const root = resolvedRepoPath();
        if (!root) {
            Toast.Error(I18n.T("noActivePath"));
            return;
        }
        System.OpenPath(joinScript(root, "docs/HOST-INTEGRATION.md"));
    }

    const env = {
        I18n,
        System,
        changed,
        state,
        servers: MCP_SERVERS,
        resolvedRepoPath,
        resolvedRuntimeUrl,
        runDoctor,
        checkRuntime,
        openSettingsUi,
        copyMcpConfig,
        useActiveWorkspace,
        openDocs,
    };

    ctx.AddPanel({
        id: "main",
        title: I18n.T("title"),
        description: I18n.T("subtitle"),
        icon: "outline-video",
        order: 25,
        width: 460,
        mobile: { title: I18n.T("title"), order: 25, kind: "menu", icon: "outline-video" },
        render: () => require("./panel").render(env),
    });

    ctx.AddCommand({
        id: "open",
        title: I18n.T("open"),
        description: I18n.T("subtitle"),
        group: I18n.T("view"),
        section: "session",
        slash: { name: "motion" },
        keywords: "motion studio video effectcraft filmcraft hyperframes blender render",
        run: () => Layout.OpenPanel("main"),
    });

    ctx.AddCommand({
        id: "doctor",
        title: I18n.T("doctor"),
        group: I18n.T("view"),
        keywords: "motion studio doctor readiness check ffmpeg blender craft",
        run: () => {
            Layout.OpenPanel("main");
            runDoctor();
        },
    });

    ctx.AddCommand({
        id: "copy-mcp",
        title: I18n.T("mcpCopy"),
        group: I18n.T("view"),
        keywords: "motion studio mcp config opencode json",
        run: copyMcpConfig,
    });

    ctx.AddCommand({
        id: "runtime-check",
        title: I18n.T("runtimeCheck"),
        group: I18n.T("view"),
        keywords: "motion studio local runtime health settings",
        run: checkRuntime,
    });
});

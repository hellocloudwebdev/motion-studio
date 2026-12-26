const ui = require("@opencode/ui");

function card(children, gap = 10) {
    return ui.frame(
        {
            w: "full",
            px: 14,
            py: 14,
            gap,
            radius: 8,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 0.5,
        },
        children
    );
}

function labelValueRow(label, value, tone = "text-strong") {
    return ui.row({ w: "full", gap: 8, justify: "between", align: "center" }, [
        ui.text(label, { size: 12, lineHeight: 16, color: "text-muted", shrink: true, minW: 0, noWrap: true, fadeOut: true }),
        ui.text(value, { size: 12, weight: "medium", lineHeight: 16, color: tone, shrink: true, minW: 0, noWrap: true, fadeOut: true }),
    ]);
}

function sectionTitle(text) {
    return ui.text(text, { size: 12, weight: "medium", lineHeight: 16, color: "text-strong" });
}

function renderDoctorCard(env) {
    const { I18n, state } = env;
    const doc = state.doctor;
    const body = [
        ui.row({ w: "full", gap: 8, justify: "between", align: "center" }, [
            sectionTitle(I18n.T("doctorTitle")),
            ui.button({
                key: "ms-run-doctor",
                text: state.doctorLoading ? I18n.T("doctorRunning") : I18n.T("doctor"),
                size: "small",
                variant: "neutral",
                disabled: state.doctorLoading,
                onPress: env.runDoctor,
            }),
        ]),
    ];

    if (state.doctorError) {
        body.push(ui.text(I18n.T("doctorFailed", { reason: state.doctorError }), { size: 12, lineHeight: 18, color: "status-danger", wrap: true }));
        return card(body);
    }

    if (!doc) {
        body.push(ui.text(I18n.T("doctorEmpty"), { size: 12, lineHeight: 18, color: "text-muted", wrap: true }));
        return card(body);
    }

    const checks = Array.isArray(doc.checks) ? doc.checks : [];
    for (const item of checks) {
        body.push(labelValueRow(
            String(item.name || "check"),
            item.available ? I18n.T("ready") : I18n.T("unavailable"),
            item.available ? "status-success" : "status-danger"
        ));
    }

    const ec = doc.craft && doc.craft.effectcraft;
    const fc = doc.craft && doc.craft.filmcraft;
    if (ec) {
        body.push(labelValueRow("EffectCraft CLI", ec.installed ? String(ec.version || I18n.T("ready")) : I18n.T("unavailable"), ec.installed ? "status-success" : "status-warning"));
    }
    if (fc) {
        body.push(labelValueRow("FilmCraft CLI", fc.installed ? String(fc.version || I18n.T("ready")) : I18n.T("unavailable"), fc.installed ? "status-success" : "status-warning"));
    }

    const creds = doc.credentials || {};
    body.push(ui.col({ w: "full", h: 0.5, fill: "border-weak" }));
    body.push(sectionTitle(I18n.T("credentialsTitle")));
    for (const [key, label] of [["openRouterApiKey", "OPENROUTER_API_KEY"], ["fishAudioApiKey", "FISH_AUDIO_API_KEY"]]) {
        const present = Boolean(creds[key] && creds[key].present);
        body.push(labelValueRow(label, present ? I18n.T("credSet") : I18n.T("credMissing"), present ? "status-success" : "text-weaker"));
    }

    const missing = Array.isArray(doc.missing) ? doc.missing : [];
    body.push(ui.text(
        missing.length ? `${I18n.T("missingLabel")}: ${missing.join(", ")}` : I18n.T("allReady"),
        { size: 12, lineHeight: 16, color: missing.length ? "status-warning" : "status-success", wrap: true }
    ));
    return card(body, 8);
}

function render(env) {
    const { I18n, state } = env;
    const repoPath = env.resolvedRepoPath();
    const runtimeUrl = env.resolvedRuntimeUrl();
    const runtimeTone = state.runtimeOk === true ? "status-success" : state.runtimeOk === false ? "status-warning" : "text-muted";

    const mcpRows = env.servers.map((srv) => ui.col({ key: `ms-srv-${srv.name}`, w: "full", gap: 2 }, [
        ui.text(srv.name, { size: 12, weight: "medium", lineHeight: 16, color: "text-strong", noWrap: true, fadeOut: true }),
        ui.text(srv.role, { size: 11, lineHeight: 15, color: "text-muted", wrap: true }),
    ]));

    return ui.col({ key: "motion-studio-panel", w: "full", h: "full", px: 16, py: 16, gap: 12, fill: "bg-base", scrollY: true }, [
        ui.col({ w: "full", gap: 4 }, [
            ui.text(I18n.T("title"), { size: 16, weight: "medium", lineHeight: 22, color: "text-strong" }),
            ui.text(I18n.T("subtitle"), { size: 12, lineHeight: 17, color: "text-muted", wrap: true }),
        ]),

        card([
            sectionTitle(I18n.T("pathLabel")),
            ui.text(repoPath || I18n.T("noActivePath"), { size: 12, lineHeight: 16, color: repoPath ? "text-base" : "text-weaker", wrap: true }),
            ui.text(I18n.T("pathHint"), { size: 11, lineHeight: 15, color: "text-muted", wrap: true }),
            ui.row({ w: "full", gap: 8, wrap: true }, [
                ui.button({ key: "ms-use-active", text: I18n.T("pathUseActive"), size: "small", variant: "ghost-muted", onPress: env.useActiveWorkspace }),
                ui.button({ key: "ms-open-docs", text: I18n.T("openDocs"), size: "small", variant: "ghost-muted", onPress: env.openDocs }),
            ]),
        ], 8),

        renderDoctorCard(env),

        card([
            ui.row({ w: "full", gap: 8, justify: "between", align: "center" }, [
                sectionTitle(I18n.T("runtime")),
                ui.button({
                    key: "ms-check-runtime",
                    text: state.runtimeLoading ? I18n.T("runtimeChecking") : I18n.T("runtimeCheck"),
                    size: "small",
                    variant: "neutral",
                    disabled: state.runtimeLoading,
                    onPress: env.checkRuntime,
                }),
            ]),
            ui.text(state.runtimeDetail || runtimeUrl, { size: 12, lineHeight: 16, color: runtimeTone, wrap: true }),
            ui.text(I18n.T("runtimeNote"), { size: 11, lineHeight: 15, color: "text-muted", wrap: true }),
            ui.row({ w: "full", gap: 8 }, [
                ui.button({ key: "ms-open-settings", text: I18n.T("runtimeOpen"), size: "small", variant: "ghost-muted", onPress: env.openSettingsUi }),
            ]),
        ], 8),

        card([
            ui.row({ w: "full", gap: 8, justify: "between", align: "center" }, [
                sectionTitle(I18n.T("mcpTitle")),
                ui.button({ key: "ms-copy-mcp", text: I18n.T("mcpCopy"), size: "small", variant: "neutral", onPress: env.copyMcpConfig }),
            ]),
            ui.text(I18n.T("mcpHint"), { size: 11, lineHeight: 15, color: "text-muted", wrap: true }),
            ...mcpRows,
        ], 8),

        ui.text(I18n.T("copyNotice"), { size: 11, lineHeight: 15, color: "text-weaker", wrap: true }),
    ]);
}

module.exports = { render };

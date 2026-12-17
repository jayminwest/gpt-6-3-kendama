import type { Session, Summary } from "./library.ts";
import { controls, field, jump, node, pause, playClip, setPlayback, text } from "./playback.ts";

let connected = false;
let sponsored = false;
let entries: Summary[] = [];
let current: Session;
let timer = 0;
const modal = node<HTMLDialogElement>("modal");
const editor = field("editor");
const asset = (name: string) => `/api/${current.id}/${name}`;
function message(msg = "") {
	node("alert").hidden = !msg;
	text("alert", msg);
	if (msg) node("alert").scrollIntoView({ block: "nearest" });
}
function fail(err: unknown) {
	const reason = err instanceof Error ? err.message : "Request failed";
	if (modal.open) text("modalError", reason);
	else message(reason);
}
async function api<T>(
	path: string,
	body?: BodyInit,
	method = body === undefined ? "GET" : "POST",
): Promise<T> {
	const r = await fetch(path, { method, body, headers: { "X-Film-Room": "1" } });
	if (r.status === 401)
		throw new Error("Access expired. Reopen your workspace or request a new invitation.");
	const data = await r.json();
	if (!r.ok) throw new Error(data.error || "Request failed.");
	return data as T;
}
function dialog(
	title: string,
	info: string,
	cta: string,
	onConfirm: () => Promise<void>,
	value?: string,
) {
	text("modalTitle", title);
	text("explain", info);
	text("confirm", cta);
	text("modalError", "");
	editor.hidden = value === undefined;
	editor.value = value ?? "";
	const yes = node("confirm");
	yes.onclick = async () => {
		yes.disabled = true;
		try {
			await onConfirm();
			modal.close();
		} catch (err) {
			fail(err);
		} finally {
			yes.disabled = false;
		}
	};
	modal.showModal();
}
function access() {
	if (connected)
		dialog(
			"Disconnect OpenRouter?",
			"This forgets the server-held connection. Revoke the issued key in OpenRouter settings to invalidate it. A server environment key must be removed by its operator.",
			"Disconnect",
			async () => {
				await api("/disconnect", "");
				await list();
			},
		);
	else
		dialog(
			"Connect OpenRouter",
			"Approve a separate key on OpenRouter. We suggest a $2 total limit and 30-day expiry; you can change both. The server keeps it in memory until disconnect or restart. Connecting does not run analysis.",
			"Continue to OpenRouter",
			async () => {
				sessionStorage.setItem("resume", location.hash);
				const { url } = await api<{ url: string }>("/connect", "");
				location.assign(url);
			},
		);
}
function element<K extends keyof HTMLElementTagNameMap>(tag: K, content = "", cls = "") {
	const el = document.createElement(tag);
	el.textContent = content;
	el.className = cls;
	return el;
}
function tile(item: Summary) {
	const a = element("a", "", "tile");
	a.href = `#${item.id}`;
	const info = element("div");
	info.append(
		element("strong", item.name),
		element("small", new Date(item.created).toLocaleDateString()),
		element(
			"small",
			item.phase ??
				(item.error
					? "Needs review"
					: `${item.duration.toFixed(1)} s · ${item.study ? "Study" : "Source"}`),
		),
	);
	if (item.duration) {
		const cover = element("img");
		cover.alt = "";
		cover.loading = "lazy";
		cover.src = `/api/${item.id}/cover.jpg`;
		a.append(cover);
	}
	a.append(info);
	return a;
}
async function list() {
	const data = await api<{ connected: boolean; sponsored?: boolean; sessions: Summary[] }>("/api");
	connected = data.connected;
	sponsored = !!data.sponsored;
	node("access").disabled = sponsored;
	entries = data.sessions;
	text("count", String(entries.length));
	text(
		"connection",
		sponsored ? "Astra sponsored" : connected ? "OpenRouter linked" : "Connect OpenRouter",
	);
	document.querySelector("i")?.classList.toggle("connected", connected);
	const all = location.hash === "#library";
	const visible = entries.slice(0, all ? entries.length : 3);
	const items = node("items");
	items.replaceChildren(...visible.map(tile));
	if (!entries.length)
		items.append(element("p", "Your saved clips and coaching films will appear here.", "empty"));
}
function loading(phase?: string) {
	node("progress").hidden = !phase;
	text("phase", phase ?? "");
	for (const id of ["preview", "analyze", "edit", "remove"]) node(id).disabled = !!phase;
}
function selection() {
	const start = field("start").valueAsNumber;
	const duration = Number((field("end").valueAsNumber - start).toFixed(3));
	return {
		start,
		duration,
		frames: Number(field("frames").value),
		focus: field("focus").value.trim(),
	};
}
function density() {
	const selected = selection();
	const { duration, frames } = selected;
	const valid =
		duration >= 0.1 && selected.start >= 0 && selected.start + duration <= current.duration + 0.001;
	text(
		"density",
		valid
			? `${duration.toFixed(2)} s · about one frame every ${Math.max(1000 / current.fps, (1000 * duration) / frames).toFixed()} ms`
			: "Select at least 0.1 s within this recording.",
	);
	const s = current.study;
	node("analysis").hidden = !(
		s &&
		s.start === selected.start &&
		Math.abs(s.duration - duration) < 0.001 &&
		s.frames === frames &&
		s.focus === selected.focus
	);
	node("preview").disabled = !!current.phase || !valid;
}
function populate() {
	const s = current.study;
	const from = s?.start ?? 0;
	field("start").value = String(from);
	field("end").value = (from + (s?.duration ?? current.duration)).toFixed(3);
	field("frames").value = String(s?.frames ?? 32);
	field("focus").value = s?.focus ?? "";
	density();
	setPlayback(current, entries);
}
function report(r: NonNullable<Session["result"]>) {
	text("reportTitle", r.plan?.title ?? "Plan needs correction");
	text("line", r.plan?.line ?? "Edit the saved reply to recover it without another charge.");
	const moments = node("moments");
	moments.replaceChildren();
	for (const m of r.plan?.moments ?? []) {
		const box = element("article", "", "panel");
		const time = r.study.start + m.at;
		const go = element("button", `↗ Review at ${time.toFixed(2)} s`);
		go.onclick = () => jump(time);
		box.append(
			element("h3", m.name),
			element("p", m.observation),
			element("strong", m.cue),
			element("p", `Drill · ${m.drill}`),
			go,
		);
		moments.append(box);
	}
	const downloads = node("downloads");
	downloads.replaceChildren();
	if (r.film) {
		const watch = element("button", "▶ Watch coaching film", "primary");
		watch.onclick = () => {
			playClip(true);
			node("stage").scrollIntoView({ block: "center" });
		};
		downloads.append(watch);
	}
	for (const file of r.film ? ["film.mp4", "drills.png", "plan.json"] : ["plan.json"]) {
		const link = element("a", `↓ ${file}`, "outline");
		link.href = `${asset(file)}?download`;
		link.download = file;
		downloads.append(link);
	}
	const cost = r.usage?.cost;
	text(
		"usage",
		`Positions and counts are estimates. Gold = estimated path, mint = suggested target. ${cost ? `Original request: ${r.usage.totalTokens} tokens · $${cost.total.toFixed(4)} ${cost.totalFromProvider ? "reported" : "estimated"}.` : ""}`,
	);
}
function preview() {
	const r = current.result;
	if (!r) return;
	const saved = r.raw !== null;
	text("sampleTitle", `${r.study.count} frames · ${r.study.duration.toFixed(2)} s`);
	text("prompt", r.request);
	node("sheets").replaceChildren(
		...Array.from({ length: r.pages }, (_, i) => {
			const img = element("img");
			img.alt = `Samples ${i + 1} of ${r.pages}`;
			img.src = asset(`sheet-${i + 1}.jpg`);
			return img;
		}),
	);
	node("gallery").hidden = saved;
	text("showFrames", saved ? "View sheets" : "Hide sheets");
	node("report").hidden = !saved;
	node("bill").hidden = saved;
	text(
		"analyze",
		sponsored ? "Use sponsored analysis" : connected ? "Analyze & render" : "Connect OpenRouter",
	);
	if (saved) report(r);
}
async function refresh(id: string, init = false) {
	clearTimeout(timer);
	const item = await api<Session>(`/api/${id}`);
	if (location.hash !== `#${id}`) return;
	const ready = init || !current?.duration;
	const finished = !init && !item.phase && current?.phase && !item.error;
	current = item;
	text("title", item.name);
	loading(item.phase);
	message(item.error);
	node("desk").hidden = !item.duration;
	if (item.duration) {
		if (ready) populate();
		if (!item.phase) {
			density();
			preview();
			node("film").disabled = !item.result?.film;
		}
	}
	if (finished && item.result)
		node(item.result.raw === null ? "analysis" : "report").scrollIntoView({ block: "start" });
	if (item.phase) timer = window.setTimeout(() => refresh(id).catch(fail), 1200);
}
async function submit(action: string, extra: Record<string, unknown> = {}) {
	const id = current.id;
	await api(`/api/${id}`, JSON.stringify({ action, key: current.study?.key, ...extra }));
	await refresh(id);
	if (action === "preview" || action === "analyze")
		node("workspace").scrollIntoView({ block: "start" });
}
async function route() {
	pause();
	clearTimeout(timer);
	message();
	const id = location.hash.slice(1);
	const all = id === "library";
	const selected = /^[0-9a-f]{32}$/.test(id);
	node("home").hidden = selected || all;
	node("history").hidden = selected;
	node("workspace").hidden = !selected;
	node("studioTab").classList.toggle("active", !all);
	node("historyTab").classList.toggle("active", all);
	text("historyTitle", all ? "All sessions" : "Recent sessions");
	node("new").hidden = !all;
	node("all").hidden = all;
	window.scrollTo(0, 0);
	await list();
	if (selected && location.hash === `#${id}`) await refresh(id, true);
}
async function upload(file?: File) {
	if (!file) return;
	if (file.size > 256 * 1024 * 1024) throw new Error("Select a video smaller than 256 MiB.");
	dialog(
		"Upload this clip?",
		`${file.name} · ${(file.size / 1048576).toFixed(1)} MiB. The full video will be stored in your private workspace until you delete it. Upload and frame previews are free.`,
		"Upload clip",
		async () => {
			text("confirm", "Uploading…");
			const { id } = await api<{ id: string }>(
				`/upload?name=${encodeURIComponent(file.name)}`,
				file,
			);
			if (location.hash === `#${id}`) await route();
			else location.hash = id;
		},
	);
}
function bind() {
	controls();
	node("access").onclick = access;
	const file = field("file");
	file.onchange = () => {
		upload(file.files?.[0]).catch(fail);
		file.value = "";
	};
	for (const btn of document.querySelectorAll("[data-upload]"))
		btn.addEventListener("click", () => file.click());
	const drop = node("drop");
	drop.ondragover = (e) => {
		e.preventDefault();
		drop.classList.add("over");
	};
	drop.ondragleave = () => drop.classList.remove("over");
	drop.ondrop = (e) => {
		e.preventDefault();
		drop.classList.remove("over");
		upload(e.dataTransfer?.files[0]).catch(fail);
	};
	for (const id of ["start", "end", "frames", "focus"]) field(id).oninput = density;
	node("preview").onclick = () => submit("preview", { selection: selection() }).catch(fail);
	node("showFrames").onclick = () => {
		const gallery = node("gallery");
		gallery.hidden = !gallery.hidden;
		text("showFrames", gallery.hidden ? "View sheets" : "Hide sheets");
	};
	node("analyze").onclick = () =>
		connected
			? dialog(
					"Send to Astra?",
					`Send ${current.study?.count} frames and the prompt to OpenRouter. This uses ${sponsored ? "your host’s sponsored" : "your"} credits once and renders locally on the server.`,
					sponsored ? "Use sponsored credits" : "Run paid analysis",
					() => submit("analyze"),
				)
			: access();
	node("manual").onclick = () => node("edit").click();
	node("edit").onclick = () =>
		dialog(
			"Edit coaching plan",
			"Times are relative to the selection. Save to replace this plan and render again without using Astra.",
			"Save & render free",
			() => submit("render", { text: editor.value }),
			current.result?.raw ??
				JSON.stringify(
					{
						title: "My study",
						line: "Trick sequence",
						moments: [
							{
								name: "Setup",
								at: 0,
								observation: "What you see",
								cue: "One adjustment",
								drill: "Practice goal",
							},
						],
					},
					null,
					2,
				),
		);
	node("remove").onclick = () =>
		dialog(
			"Delete session?",
			"The video, every cached plan and all exports for this clip will be removed from the workspace.",
			"Delete permanently",
			async () => {
				await api(`/api/${current.id}`, undefined, "DELETE");
				location.hash = "library";
			},
		);
	window.onhashchange = () => route().catch(fail);
}
const resume = sessionStorage.getItem("resume");
sessionStorage.removeItem("resume");
if (resume && !location.hash) history.replaceState(null, "", resume);
bind();
route().catch(fail);

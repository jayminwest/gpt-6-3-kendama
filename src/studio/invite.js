const code = location.hash.slice(1);
const sponsor = location.pathname === "/sponsor";
const accept = document.getElementById("accept");
const notice = document.getElementById("notice");
function explain(head, body) {
	document.getElementById("headline").textContent = head;
	document.getElementById("instructions").textContent = body;
}
if (sponsor) {
	document.querySelector("small").textContent =
		"You can revoke the dedicated guest key at openrouter.ai/keys. The server holds the key in memory; restarting the server ends sponsorship.";
	if (code === "approved")
		explain(
			"Guest coaching enabled.",
			"Your friend can now use Astra within the key limit you approved. Have them refresh Film Room. You can close this page.",
		);
}
if (/^[A-Za-z0-9_-]{43}$/.test(code)) {
	if (sponsor) {
		explain(
			"Sponsor one guest",
			"Use your OpenRouter account to fund this pass. Review the suggested $2 total key limit and 30-day expiry before approving. Your friend never sees the key. Do not forward this page.",
		);
		accept.textContent = "Review on OpenRouter →";
	} else {
		explain(
			"Your film room is ready.",
			"No signup. This link works once. Open it in your regular browser, not an email preview or private tab. Accepting gives this browser 30 days of access. Clearing cookies loses access.",
		);
	}
	accept.hidden = false;
	accept.onclick = async () => {
		accept.disabled = true;
		try {
			const response = await fetch(sponsor ? "/sponsor" : "/claim", {
				method: "POST",
				headers: { "X-Film-Room": "1" },
				body: code,
			});
			if (!response.ok)
				throw new Error("Link already used, expired or revoked. Request a fresh link.");
			history.replaceState(null, "", location.pathname);
			location.replace(sponsor ? (await response.json()).url : "/");
		} catch (err) {
			notice.textContent = err.message;
			accept.disabled = false;
		}
	};
}

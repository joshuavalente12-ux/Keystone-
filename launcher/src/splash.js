"use strict";
const q = new URLSearchParams(location.search);
const title = q.get("title") || "Game";
document.getElementById("title").textContent = title;
document.title = `${title} · Loading`;
const cover = q.get("cover");
if (cover && /^https:/.test(cover)) document.getElementById("bg").style.backgroundImage = `url("${cover.replace(/"/g, "%22")}")`;
else document.getElementById("bg").style.background = "linear-gradient(135deg, #4c1d95, #0c4a6e)";

const text = document.getElementById("text");
const pct = document.getElementById("pct");
const bar = document.getElementById("bar");
const fill = document.getElementById("fill");
const cancel = document.getElementById("cancel");
cancel.onclick = () => window.splash.cancel();

window.splash.onState((s) => {
  if (s.phase === "error") {
    document.body.classList.add("error");
    text.textContent = s.text || "Something went wrong.";
    pct.textContent = "";
    cancel.textContent = "Close";
    return;
  }
  text.textContent = (s.text || "Loading") + "…";
  const known = typeof s.progress === "number" && s.progress > 0 && s.progress < 1 && s.phase !== "start" && s.phase !== "prepare";
  bar.classList.toggle("busy", !known);
  fill.style.width = known ? `${Math.round(s.progress * 100)}%` : "";
  pct.textContent = known ? `${Math.round(s.progress * 100)}%` : "";
});

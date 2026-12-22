import { previewAttachment } from "./previewChecks";
import { h, toast } from "./ui";

interface Frame { mediaTime: number; presentedFrames: number }

export function timingReport(frames: Frame[], dropped: number) {
  const deltas: number[] = [];
  let skipped = 0;
  for (let i = 1; i < frames.length; i++) {
    const gap = frames[i].presentedFrames - frames[i - 1].presentedFrames;
    const ms = (frames[i].mediaTime - frames[i - 1].mediaTime) * 1000;
    if (gap === 1 && ms > 0) deltas.push(ms);
    if (gap > 1) skipped += gap - 1;
  }
  deltas.sort((a, b) => a - b);
  const pct = (q: number) => deltas[Math.ceil(q * deltas.length) - 1].toFixed(2);
  const range = frames.length ? " from " + frames[0].mediaTime.toFixed(2) + "s to " + frames.at(-1)!.mediaTime.toFixed(2) + "s" : "";
  return [
    "Recording playback" + range + " · " + frames.length + " frames observed",
    deltas.length >= 2 ? "Media timestamps (" + deltas.length + " consecutive intervals) · median " + pct(.5)
      + " ms · p95 " + pct(.95) + " ms · longest " + pct(1) + " ms" : "Too few consecutive frames to measure intervals.",
    "Frames skipped by the sampler " + skipped + " · browser playback drops " + dropped,
    "These measurements describe local recording playback. Original game performance remains unverified.",
  ].join("\n");
}

export function openVideoReview() {
  const chat = previewAttachment();
  const file = h("input", { type: "file", accept: "video/*", "aria-label": "Local recording" });
  const video = h("video", { controls: true, muted: true, preload: "metadata", style: "width:100%;max-height:41vh;background:#101116" });
  const report = h("div", { style: "white-space:pre-wrap;line-height:1.6" });
  const sample = h("button", { class: "btn", disabled: true }, "Measure 10s");
  const attach = h("button", { class: "btn", disabled: true }, "Attach report");
  const extract = h("button", { class: "btn primary", disabled: true }, "Attach current frame");
  const done = h("button", { class: "btn" }, "Close");
  const dialog = h("dialog", { class: "dialog", "aria-label": "Inspect recording", style: "width:min(760px,92vw);max-height:90vh;overflow:auto;color:var(--fg)" },
    h("strong", null, "Inspect recording"), file, video, report,
    h("div", { class: "muted" }, "The video stays local. " + (chat?.vision
      ? "Pause on the frame you want to attach to your " + chat.model + " draft."
      : "Attach the text report to your draft. The current model accepts text only.")),
    h("div", { class: "dialog-actions", style: "flex-wrap:wrap" }, done, sample, attach, extract));
  let url = "", callback = 0, timer = 0, measuring = false;
  let frames: Frame[] = [];
  let initialDrops = 0;
  const canMeasure = typeof video.requestVideoFrameCallback === "function";
  function buttons() {
    const ready = video.readyState >= 2 && !video.seeking;
    sample.disabled = !canMeasure || !ready && !measuring;
    sample.textContent = measuring ? "Stop measuring" : "Measure 10s";
    extract.disabled = !chat?.vision || measuring || !video.paused || !ready;
  }
  function stop() {
    if (!measuring) return;
    measuring = false;
    window.clearTimeout(timer);
    video.cancelVideoFrameCallback(callback);
    video.pause();
    report.textContent = timingReport(frames, Math.max(0, video.getVideoPlaybackQuality().droppedVideoFrames - initialDrops));
    attach.disabled = !chat || frames.length < 3;
    buttons();
  }
  function tick(_now: number, { mediaTime, presentedFrames }: VideoFrameCallbackMetadata) {
    if (!measuring) return;
    frames.push({ mediaTime, presentedFrames });
    if (mediaTime - frames[0].mediaTime >= 10 || frames.length >= 2400) return stop();
    callback = video.requestVideoFrameCallback(tick);
  }
  sample.onclick = () => {
    if (measuring) return stop();
    frames = [];
    attach.disabled = true;
    measuring = true;
    initialDrops = video.getVideoPlaybackQuality().droppedVideoFrames;
    report.textContent = "Measuring playback for up to 10 seconds…";
    buttons();
    callback = video.requestVideoFrameCallback(tick);
    timer = window.setTimeout(stop, 10_500);
    void video.play().catch(() => { stop(); toast("Unable to play this recording.", "error"); });
  };
  attach.onclick = () => { chat?.attachText(report.textContent!, "recording-timing"); dialog.close(); };
  extract.onclick = () => {
    if (!chat?.vision || !video.paused || video.seeking || video.readyState < 2) return;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / video.videoWidth, 1200 / video.videoHeight);
    canvas.width = Math.max(1, Math.floor(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.floor(video.videoHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return toast("Unable to read the frame.", "error");
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", .84);
    if (jpeg.length > 2_000_000) return toast("This frame is too large. Try a different frame.", "error");
    chat.attach(jpeg, "frame-" + video.currentTime.toFixed(3) + "s");
    dialog.close();
  };
  video.onloadeddata = video.onplay = video.onseeked = buttons;
  video.onpause = video.onseeking = () => { stop(); buttons(); };
  video.onerror = () => { stop(); attach.disabled = true; buttons(); report.textContent = "This video could not be decoded. Try MP4 or WebM."; };
  file.onchange = () => {
    const recording = file.files?.[0];
    if (!recording) return;
    stop();
    if (url) URL.revokeObjectURL(url);
    attach.disabled = true;
    report.textContent = canMeasure ? "" : "Frame measurement is unavailable in this webview.";
    video.src = url = URL.createObjectURL(recording);
    buttons();
  };
  done.onclick = () => dialog.close();
  dialog.onkeydown = e => e.stopPropagation();
  dialog.onclose = () => {
    stop();
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (url) URL.revokeObjectURL(url);
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
}

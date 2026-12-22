import { jobList, jobRead, jobStop } from "./api";
import { h, toast, confirmBox } from "./ui";

export async function showJobs() {
  try {
    const jobs = await jobList();
    if (!jobs.length) return toast("No background jobs in this session.");
    const log = h("pre", { style: "font-size:12px;overflow:auto;max-height:44vh;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text" });
    const rows = h("div", { style: "max-height:24vh;overflow:auto" });
    const dialog = h("dialog", { class: "dialog", style: "margin:auto;color:var(--fg);background:var(--bg-popup);width:min(700px,94vw)",
      onclose: () => dialog.remove() }, h("strong", null, "Background jobs"), rows, log,
      h("button", { class: "btn", onclick: () => dialog.close() }, "Close"));
    for (const job of jobs) {
      const read = async () => {
        try {
          const j = await jobRead(job.id);
          stop.hidden = !j.running;
          log.textContent = "Job " + j.id + (j.running ? " · Running" : " · Exit " + (j.code ?? "unknown")) + "\n\n" + j.output;
          log.scrollTop = log.scrollHeight;
        } catch (e) { log.textContent = String(e); }
      };
      const stop = h("button", { class: "btn danger", hidden: !job.running, onclick: async () => {
        dialog.close();
        if (await confirmBox("Stop job " + job.id + " and its child processes?\n" + job.command_line, "Stop", true)) {
          try { await jobStop(job.id); } catch (e) { toast(String(e), "error"); }
        }
        void showJobs();
      } }, "Stop");
      rows.append(h("div", { style: "display:flex;gap:6px;margin-bottom:6px" }, h("button", {
        class: "btn", title: "Read latest output · " + job.command_line, style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap", onclick: read,
      }, "↻  " + job.id + " · " + job.command_line), stop));
    }
    document.body.append(dialog);
    dialog.showModal();
    rows.querySelector("button")?.click();
  } catch (e) { toast(String(e), "error"); }
}

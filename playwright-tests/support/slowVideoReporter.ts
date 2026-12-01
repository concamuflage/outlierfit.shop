import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Reporter, Suite } from "@playwright/test/reporter";

const run = promisify(execFile);
const requireFromReporter = createRequire(__filename);

/** Resolves the FFmpeg binary used by Playwright, e.g. ffmpeg-mac in its browser cache. */
function ffmpegPath(): string {
  try {
    const { registry } = requireFromReporter("playwright-core/lib/server/registry/index");
    return registry.findExecutable("ffmpeg")?.executablePath() ?? "ffmpeg";
  } catch {
    return "ffmpeg";
  }
}

/** Points the local HTML report at 0.01× copies while preserving each original video.webm. */
export default class SlowVideoReporter implements Reporter {
  private suite?: Suite;

  /** Stores the run's suite so both successful and failed video attachments can be processed. */
  onBegin(_config: unknown, suite: Suite) {
    this.suite = suite;
  }

  /** Stretches video timestamps before the HTML reporter copies attachments into its data directory. */
  async onEnd() {
    const videos = this.suite?.allTests().flatMap(test =>
      test.results.flatMap(result => result.attachments.filter(attachment =>
        attachment.name === "video" && attachment.path?.endsWith(".webm")
      ))
    ) ?? [];
    if (videos.length === 0) return;

    const ffmpeg = ffmpegPath();
    for (const video of videos) {
      const source = video.path!;
      const slow = join(dirname(source), `${basename(source, ".webm")}-0.01x.webm`);
      try {
        // Scale packet timestamps 100-fold without re-encoding, e.g. a 4-second clip plays for about 6:40.
        await run(ffmpeg, ["-nostdin", "-loglevel", "error", "-y", "-itsscale", "100",
          "-i", source, "-map", "0:v:0", "-c", "copy", slow], { timeout: 30_000 });
        video.path = slow;
      } catch {
        console.warn(`Could not slow ${basename(source)} to 0.01×. The report will use the original recording.`);
      }
    }
  }
}

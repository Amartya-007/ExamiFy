import { z } from "zod";
import PDFDocument from "pdfkit";
import { authenticated, endpoint, HttpError } from "@/lib/http";
import { reportView } from "@/lib/presentation";

export const runtime = "nodejs";

// Export interview feedback as a downloadable PDF.
export function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { db } = await authenticated();
    const id = z.uuid().parse((await ctx.params).id);

    // Retrieve the interview and latest completed attempt concurrently.
    const [interviewResult, attemptResult] = await Promise.all([
      db.from("interviews").select("*").eq("id", id).maybeSingle(),

      db
        .from("attempts")
        .select("*,feedback!inner(report)")
        .eq("interview_id", id)
        .not("ended_at", "is", null)
        .order("ended_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const { data: interview, error: interviewError } = interviewResult;
    const { data: attempt, error: attemptError } = attemptResult;

    // Validate interview availability.
    if (interviewError) {
      throw interviewError;
    }

    if (!interview) {
      throw new HttpError(404, "Interview not found.");
    }

    if (attemptError) {
      throw attemptError;
    }

    // Normalize the feedback relationship.
    const feedback = Array.isArray(attempt?.feedback)
      ? attempt.feedback[0]
      : attempt?.feedback;

    if (!attempt || !feedback?.report) {
      throw new HttpError(404, "Feedback not found.");
    }

    // Prepare the report and initialize the PDF document.
    const report = reportView(attempt, interview, feedback.report);
    const doc = new PDFDocument({ margin: 54 });
    const chunks: Buffer[] = [];

    // Collect PDF data and handle generation errors.
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on("data", (chunk: Buffer) => chunks.push(chunk));
      doc.once("end", () => resolve(Buffer.concat(chunks)));
      doc.once("error", reject);
    });

    // Report title and interview details.
    doc
      .fontSize(22)
      .text("ExamiFy Interview Report")
      .moveDown()
      .fontSize(14)
      .text(`${report.role} · ${report.level}`)
      .fontSize(12)
      .text(`Score: ${report.overallScore} · ${report.scoreBand}`);

    // Recommended area of improvement.
    doc
      .moveDown()
      .text(
        `Work on next: ${report.workOnNext.skill} (${report.workOnNext.score})`,
      )
      .text(report.workOnNext.advice);

    // Individual skill scores and summaries.
    doc.moveDown().text("Skills");

    for (const skill of report.skills) {
      doc.text(`${skill.label}: ${skill.score} — ${skill.summary}`);
    }

    // Final assessment and conversation transcript.
    doc
      .moveDown()
      .text("Assessment")
      .text(report.finalAssessment)
      .moveDown()
      .text("Transcript");

    for (const turn of report.transcript) {
      doc.text(`${turn.speaker}: ${turn.text}`);
    }

    // Finalize the PDF and return it as a downloadable file.
    doc.end();

    return new Response(new Uint8Array(await done), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="examify-${id}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  });
}

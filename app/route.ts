// Returns the application's root response.
export function GET() {
  return Response.json({ service: "ExamiFy", status: "ready", api: "/api" });
}

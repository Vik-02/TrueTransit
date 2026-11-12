import { connection } from "next/server";
import { readGameDayConfig } from "@/services/gameDay";

export async function GET() {
  await connection();
  return Response.json(await readGameDayConfig(process.env), { headers: { "Cache-Control": "no-store" } });
}

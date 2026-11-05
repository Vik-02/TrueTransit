import { connection } from "next/server";
import { getTrafficSnapshot } from "@/services/traffic";

export async function GET() {
  await connection(); // always run at request time, never at build
  return Response.json(await getTrafficSnapshot());
}

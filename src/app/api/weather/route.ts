import { connection } from "next/server";
import { getWeatherSnapshot } from "@/services/weather";

export async function GET() {
  await connection(); // always run at request time, never at build
  return Response.json(await getWeatherSnapshot());
}

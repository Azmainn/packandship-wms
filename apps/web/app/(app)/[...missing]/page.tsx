import { notFound } from "next/navigation";

/** An unknown URL inside the app gets the same not found page, with the shell (AC-16). */
export default function Missing() {
  notFound();
}

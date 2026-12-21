import { notFound } from "next/navigation";
import Home from "../page";
import { parseAppRoute } from "@/lib/appRoute";

/**
 * Per-screen deep links (/create, /chats, /profile, /ride/<uuid>, …)
 * serve the same single-page app shell; LoopContext reads the path and
 * opens the matching screen. Paths that are not app screens stay real
 * 404s. Static routes (/terms, /privacy, /api/*) take precedence over
 * this catch-all.
 */
export default async function AppScreenPage({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const route = parseAppRoute(`/${slug.join("/")}`);
  if (!route.known) notFound();
  return <Home />;
}

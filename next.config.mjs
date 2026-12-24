import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

const devAllowedOrigins = process.env.NEXT_DEV_ALLOWED_ORIGINS?.split(",")
	.map((s) => s.trim())
	.filter(Boolean);

/** @type {import('next').NextConfig} */
const nextConfig = {
	output: process.env.NODE_ENV === "development" ? undefined : "standalone",
	// undici is loaded at run time from node_modules instead of being bundled,
	// so the address-checking connection in lib/models/guarded-fetch.ts uses the
	// installed package.
	serverExternalPackages: ["undici"],
	// lib/models/real-undici.ts loads undici by a file path computed at run
	// time, which the build's file tracing cannot see, so the package is named
	// here to put it in the standalone output's own node_modules.
	outputFileTracingIncludes: { "/**": ["./node_modules/undici/**/*"] },
	// Stops `next dev` writing an agent-rules block into AGENTS.md when an AI
	// agent runs it.
	agentRules: false,
	experimental: {
		// Advisories reach the team through the dependency audit and Dependabot,
		// so a build run by an AI agent does not exit non-zero on one.
		agentUpgrade: false,
	},
	// Next 16 blocks cross-origin dev requests (HMR, /_next/static chunks) by
	// default. Set NEXT_DEV_ALLOWED_ORIGINS (comma-separated hosts, no
	// protocol) when running `next dev` for LAN review; leave it unset for a
	// normal localhost-only dev server and for production, where this key is
	// never consulted.
	...(devAllowedOrigins?.length
		? { allowedDevOrigins: devAllowedOrigins }
		: {}),
	images: {
		unoptimized: process.env.NODE_ENV === "development",
		remotePatterns: [
			{
				protocol: "https",
				hostname: "images.unsplash.com",
				port: "",
				pathname: "**/*",
			},
		],
	},
	// Rules that need nothing from the page's own scripts, sent on every
	// response: no plug-in content, no base-address changes, forms post only to
	// this site, and no other site may frame the app. Linking an account in
	// Settings posts a form to this site that answers with a redirect to the
	// provider, and browsers check that redirect against form-action, so the
	// two sign-in providers are listed beside 'self'.
	async headers() {
		return [
			{
				source: "/:path*",
				headers: [
					{
						key: "Content-Security-Policy",
						value:
							"object-src 'none'; base-uri 'self'; form-action 'self' https://github.com https://accounts.google.com; frame-ancestors 'none'",
					},
				],
			},
		];
	},
	// Redirect old /documentation URLs to new /docs URLs
	async redirects() {
		return [
			{
				source: "/documentation",
				destination: "/docs",
				permanent: true,
			},
			{
				source: "/documentation/:path*",
				destination: "/docs/:path*",
				permanent: true,
			},
			// D1 phase 2 — the approved 1.0 page map moved these under the
			// TEA Curriculum and introduced Platform Guide as a new top-level
			// section.
			{
				source: "/docs/curriculum/quick-reference/:path*",
				destination: "/docs/platform-guide/reference/:path*",
				permanent: true,
			},
			{
				source: "/docs/curriculum/hands-on/case-studies/:path*",
				destination: "/docs/curriculum/case-studies/:path*",
				permanent: true,
			},
			{
				source: "/docs/curriculum/hands-on",
				destination: "/docs/curriculum",
				permanent: true,
			},
			{
				source: "/docs/curriculum/tea-specialist",
				destination: "/docs/curriculum/after-1-0",
				permanent: true,
			},
			{
				source: "/docs/curriculum/tea-expert",
				destination: "/docs/curriculum/after-1-0",
				permanent: true,
			},
			{
				source: "/docs/data-retention-policy",
				destination: "/docs/platform-guide/data-retention-policy",
				permanent: true,
			},
			// The standalone guides were removed from the curriculum (2026-09).
			{
				source: "/docs/curriculum/standalone/:path*",
				destination: "/docs/curriculum",
				permanent: true,
			},
			// Sections with no index page send their own address to a page in
			// the section. These are temporary because a section may later get a
			// page of its own at that address, and browsers keep permanent
			// redirects.
			{
				source: "/docs/technical-guide/architecture",
				destination: "/docs/technical-guide/architecture/overview",
				permanent: false,
			},
			{
				source: "/docs/technical-guide/getting-started",
				destination: "/docs/technical-guide/getting-started/docker-quickstart",
				permanent: false,
			},
			{
				source: "/docs/technical-guide/contributing",
				destination: "/docs/technical-guide/contributing/pull-requests",
				permanent: false,
			},
			{
				source: "/docs/technical-guide/ci-cd-pipeline",
				destination: "/docs/technical-guide/ci-cd-pipeline/pipeline-overview",
				permanent: false,
			},
		];
	},
};

export default withMDX(nextConfig);

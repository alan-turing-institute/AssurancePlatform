"use client";

import { ApiReferenceReact } from "@scalar/api-reference-react";

import "@scalar/api-reference-react/style.css";
import { apiReferenceConfiguration } from "./configuration";

export default function ApiDocsPage() {
	return <ApiReferenceReact configuration={apiReferenceConfiguration} />;
}

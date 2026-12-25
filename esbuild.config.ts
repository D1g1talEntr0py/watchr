// Usage: node esbuild.config.ts [--minify]
// Emits dist/watchr.js (+ .js.map) as the only runtime artifact and dist/**/*.d.ts via the TypeScript Program API.

import * as esbuild from 'esbuild';
import { API, DiagnosticCategory, formatDiagnosticsWithColorAndContext, type Diagnostic } from 'typescript/sync';
import { isStringLiteral } from 'typescript/ast';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { access, constants, readdir, readFile, rm } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values: { minify } } = parseArgs({ options: { minify: { type: 'boolean', default: false } } });
const { name, version, license, author } = JSON.parse(await readFile('package.json', 'utf-8')) as Record<string, string>;
const outdir = 'dist';
const relativeSpecifierPattern = /^\.\.?\//;
const fileExtensionPattern = /\.[a-z\d]+$/i;

async function exists(filePath: string) {
	try {
		await access(filePath, constants.F_OK);
		return true;
	} catch (error) {
		// File does not exist - check for any error with ENOENT code
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return false }
		// Other errors (e.g., permissions issues)
		throw error;
	}
}

// Clean output directory before build
if (await exists(outdir)) {
	await Promise.all((await readdir(outdir)).map((file) => rm(join(outdir, file), { recursive: true, force: true })));
}

/** Emit declarations with ESM-compatible relative specifiers. */
function emitDeclarations(): void {
	using api = new API();

	function reportDiagnostics(diagnostics: readonly Diagnostic[]): void {
		if (!diagnostics.length) { return }

		const message = formatDiagnosticsWithColorAndContext(diagnostics, api);

		if (diagnostics.some((diagnostic) => diagnostic.category === DiagnosticCategory.Error)) {
			throw new Error(message);
		}

		console.error(message);
	}

	const { fileNames, options, errors } = api.parseConfigFile('tsconfig.json');

	reportDiagnostics(errors);

	using program = api.createProgram(fileNames, { ...options, emitDeclarationOnly: true, incremental: false, noEmitOnError: true });

	const { outputFiles, diagnostics, emitSkipped } = program.emitToString();

	reportDiagnostics(diagnostics);

	if (emitSkipped || !outputFiles.size) { throw new Error('TypeScript emitted no declarations.') }

	for (const [ fileName, { text } ] of outputFiles) {
		using declaration = api.createSourceFile(fileName, text);
		let output = text;

		// Insert before closing quotes from right to left so source offsets stay valid.
		for (const specifier of declaration.sourceFile.imports.toSorted((a, b) => b.end - a.end)) {
			if (isStringLiteral(specifier) && relativeSpecifierPattern.test(specifier.text) && !fileExtensionPattern.test(specifier.text)) {
				const offset = specifier.end - 1;
				output = `${output.slice(0, offset)}.js${output.slice(offset)}`;
			}
		}

		if (output.includes('Temporal.')) { output = `/// <reference lib="esnext.temporal" />${api.getNewLine()}${output}` }

		mkdirSync(dirname(fileName), { recursive: true });
		writeFileSync(fileName, output);
	}
}

emitDeclarations();

await esbuild.build({
	entryPoints: [ 'src/watchr.ts' ],
	outdir,
	outbase: 'src',
	format: 'esm',
	platform: 'node',
	target: 'esnext',
	bundle: true,
	minify,
	sourcemap: true,
	// `/*!` marks the banner as a legal comment so esbuild keeps it when minifying.
	banner: { js: `/*! ${name} v${version} | ${license} License | (c) ${author} */` },
	legalComments: 'inline',
	external: [ 'temporal-polyfill-lite' ],
	supported: { decorators: false }
});

console.log(`⚡ Build complete${minify ? ' (minified)' : ''}.`);

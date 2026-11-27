import { defineConfig } from '@vscode/test-cli';

export default defineConfig([
	{ label: 'extension', files: 'out/test/**/!(codeStyleWorkspace).test.js', workspaceFolder: '.' },
	{
		label: 'code-style-workspace',
		files: 'out/test/codeStyle/codeStyleWorkspace.test.js',
		workspaceFolder: 'src/test/fixtures/codeStyle/projects.code-workspace',
	},
]);

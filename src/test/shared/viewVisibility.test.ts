import * as assert from 'node:assert';
import * as path from 'node:path';
import * as fs from 'node:fs';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');

/** Условие показа: рабочая область является проектом 1С. */
const IS_PROJECT = '1c-platform-tools.is1CProject == true';

/**
 * Представления, которые нужны и вне проекта 1С.
 *
 * Панель проектов - единственное место, откуда проект открывают, цели отладки живут
 * по состоянию отладки, а панель «1С: Администрирование» к рабочей области не привязана:
 * список баз и кластер нужны и без исходников конфигурации под рукой.
 */
const ALWAYS_AVAILABLE = new Map<string, string>([
	['1c-platform-tools-projects-workspace', 'панель проектов работает без открытого проекта'],
	['1c-platform-tools-projects-favorites', 'панель проектов работает без открытого проекта'],
	['1c-platform-tools-projects-all', 'панель проектов работает без открытого проекта'],
	['1c-platform-tools-projects-help', 'панель проектов работает без открытого проекта'],
	['1c-platform-tools-admin-clusters', 'администрирование кластера не зависит от рабочей области'],
	['1c-platform-tools-admin-infobases', 'список информационных баз платформы не зависит от рабочей области'],
	['1c-platform-tools-admin-help', 'панель администрирования не зависит от рабочей области'],
	['1c-platform-tools-debug-targets', 'показывается по состоянию отладки'],
]);

interface ViewContribution {
	id: string;
	when?: string;
	type?: 'tree' | 'webview';
	visibility?: 'visible' | 'collapsed' | 'hidden';
}

function readViewContributions(): { views: Record<string, ViewContribution[]>; viewsContainers: Record<string, ViewContribution[]> } {
	const raw = fs.readFileSync(path.join(EXTENSION_ROOT, 'package.json'), 'utf8');
	return JSON.parse(raw).contributes;
}

function readViews(): ViewContribution[] {
	return Object.values(readViewContributions().views).flat();
}

suite('видимость представлений', () => {
	test('вне проекта 1С видны только проекты, администрирование и цели отладки', () => {
		const missing = readViews()
			.filter((view) => !ALWAYS_AVAILABLE.has(view.id))
			.filter((view) => !view.when?.includes(IS_PROJECT))
			.map((view) => view.id);

		assert.deepStrictEqual(
			missing,
			[],
			`без условия «${IS_PROJECT}» остались представления: ${missing.join(', ')}. ` +
				'Контейнер прячется только тогда, когда скрыты все его представления.'
		);
	});

	test('список исключений не разъехался с манифестом', () => {
		const ids = new Set(readViews().map((view) => view.id));
		const stale = [...ALWAYS_AVAILABLE.keys()].filter((id) => !ids.has(id));

		assert.deepStrictEqual(stale, [], `в манифесте нет представлений: ${stale.join(', ')}`);
	});

	test('Code Style переключает дерево настроек и свойства, в том числе для кандидатов без packagedef', () => {
		const { views, viewsContainers } = readViewContributions();
		const id = '1c-platform-tools-code-style';
		const candidateCondition = `${IS_PROJECT} || 1c-platform-tools.project.hasCandidates`;
		const propertiesOpen = '1c-platform-tools.codeStyle.settings.propertiesOpen';
		assert.strictEqual(viewsContainers.activitybar.find(container => container.id === id)?.when, candidateCondition);
		assert.deepStrictEqual(views[id].map(view => view.id), [`${id}-issues`, `${id}-settings`, `${id}-rule-properties`]);

		const [issues, settings, properties] = views[id];
		assert.strictEqual(issues.when, IS_PROJECT);
		assert.strictEqual(settings.when, `(${candidateCondition}) && !${propertiesOpen}`);
		assert.strictEqual(settings.type ?? 'tree', 'tree');
		assert.strictEqual(settings.visibility, 'visible');
		assert.strictEqual(properties.when, `(${candidateCondition}) && ${propertiesOpen}`);
		assert.strictEqual(properties.type, 'webview');
		assert.strictEqual(properties.visibility, 'visible');
	});
});

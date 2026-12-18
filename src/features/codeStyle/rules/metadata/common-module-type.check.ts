import { COMMON_MODULES_DIRECTORY } from '../../../../shared/objectPaths';
import { isAdopted } from '../../sources/metadata/isAdopted';
import { PLATFORM_TOOLS_VERSION } from '../../core/ruleCatalog/ruleVersions';
import { SourceDataError } from '../../core/sourceError';
import type { PropertyDifference } from '../../contracts/diagnostics';
import type { RuleDefinition } from '../../contracts/rule';
import type { TargetDescriptor } from '../../contracts/targets';

const PROPERTIES = [
	{ key: 'clientManagedApplication', label: 'Клиент (управляемое приложение)' },
	{ key: 'clientOrdinaryApplication', label: 'Клиент (обычное приложение, толстый клиент)' },
	{ key: 'server', label: 'Сервер' },
	{ key: 'serverCall', label: 'Вызов сервера' },
	{ key: 'externalConnection', label: 'Внешнее соединение' },
	{ key: 'global', label: 'Глобальный' },
	{ key: 'privileged', label: 'Привилегированный' },
	{ key: 'returnValuesReuse', label: 'Повторное использование возвращаемых значений' },
] as const;

type Language = 'ru' | 'en';
type Reuse = 'DONT_USE' | 'DURING_REQUEST' | 'DURING_SESSION';
type Profile = {
	readonly id: string;
	readonly ru: string;
	readonly en: string;
	readonly label: string;
	readonly values: readonly [boolean, boolean, boolean, boolean, boolean, boolean, boolean, Reuse];
};
type CheckedProperty = {
	readonly index: number;
	readonly propertyKey: string;
	readonly label: string;
	readonly value: boolean | Reuse;
};

const N = 'DONT_USE';
const T = 'DURING_SESSION';

const PROFILES = [
	{ id: 'SERVER', ru: '', en: '', label: 'серверный', values: [false, true, true, false, true, false, false, N] },
	{ id: 'CLIENT', ru: 'Клиент', en: 'Client', label: 'клиентский', values: [true, true, false, false, false, false, false, N] },
	{ id: 'CLIENT_SERVER', ru: 'КлиентСервер', en: 'ClientServer', label: 'клиент-серверный', values: [true, true, true, false, true, false, false, N] },
	{ id: 'SERVER_CALL', ru: 'ВызовСервера', en: 'ServerCall', label: 'серверный с вызовом сервера', values: [false, false, true, true, false, false, false, N] },
	{ id: 'SERVER_CALL_CACHED', ru: 'ВызовСервераПовтИсп', en: 'ServerCallCached', label: 'серверный с вызовом сервера и повторным использованием', values: [false, false, true, true, false, false, false, T] },
	{ id: 'CLIENT_GLOBAL', ru: 'Глобальный', en: 'Global', label: 'клиентский глобальный', values: [true, true, false, false, false, true, false, N] },
	{ id: 'SERVER_GLOBAL', ru: 'СерверГлобальный', en: 'ServerGlobal', label: 'серверный глобальный', values: [false, true, true, false, true, true, false, N] },
	{ id: 'CLIENT_CACHED', ru: 'КлиентПовтИсп', en: 'ClientCached', label: 'клиентский с повторным использованием', values: [true, true, false, false, false, false, false, T] },
	{ id: 'SERVER_CACHED', ru: 'ПовтИсп', en: 'Cached', label: 'серверный с повторным использованием', values: [false, true, true, false, true, false, false, T] },
	{ id: 'SERVER_FULL_ACCESS', ru: 'ПолныеПрава', en: 'FullAccess', label: 'серверный с полными правами', values: [false, false, true, false, false, false, true, N] },
	{ id: 'SERVER_OVERRIDABLE', ru: 'Переопределяемый', en: 'Overridable', label: 'серверный переопределяемый', values: [false, true, true, false, true, false, false, N] },
	{ id: 'CLIENT_OVERRIDABLE', ru: 'КлиентПереопределяемый', en: 'ClientOverridable', label: 'клиентский переопределяемый', values: [true, true, false, false, false, false, false, N] },
	{ id: 'SERVER_LOCALIZATION', ru: 'Локализация', en: 'Localization', label: 'серверный для локализации', values: [false, true, true, false, true, false, false, N] },
	{ id: 'CLIENT_LOCALIZATION', ru: 'КлиентЛокализация', en: 'ClientLocalization', label: 'клиентский для локализации', values: [true, true, false, false, false, false, false, N] },
] as const satisfies readonly Profile[];

const REUSE_LABELS: Readonly<Record<Reuse, string>> = {
	DONT_USE: 'Не использовать',
	DURING_REQUEST: 'На время вызова',
	DURING_SESSION: 'На время сеанса',
};

function labelForValue(value: boolean | Reuse): string {
	if (typeof value === 'boolean') { return value ? 'Да' : 'Нет'; }
	return REUSE_LABELS[value];
}

function isReuse(value: unknown): value is Reuse {
	return value === N || value === 'DURING_REQUEST' || value === T;
}

function findViolation(name: string, language: Language, properties: readonly CheckedProperty[]) {
	if (PROFILES.some((profile) => properties.every(({ index, value }) => profile.values[index] === value))) {
		return undefined;
	}

	let expected: Profile = PROFILES[0];
	for (const profile of PROFILES) {
		const suffix = profile[language];
		if (suffix.length > expected[language].length && name.endsWith(suffix)) {
			expected = profile;
		}
	}
	const propertyDifferences: PropertyDifference[] = [];
	for (const { index, propertyKey, label, value } of properties) {
		const expectedValue = expected.values[index];
		if (value !== expectedValue) {
			propertyDifferences.push({
				propertyKey,
				actual: value,
				expected: expectedValue,
				message: `${label}: ${labelForValue(value)} → ${labelForValue(expectedValue)}`,
			});
		}
	}
	return { profileId: expected.id, profileLabel: expected.label, propertyDifferences };
}

function configurationLanguage(scriptVariant: string | undefined): Language {
	switch (scriptVariant?.toUpperCase()) {
		case 'RUSSIAN': return 'ru';
		case 'ENGLISH':
		case '':
		case undefined: return 'en';
		default: throw new SourceDataError('metadataPropertiesInvalid', 'Некорректный вариант встроенного языка конфигурации.');
	}
}

function isMobileOnly(usePurposes: readonly string[]): boolean {
	const mobilePurposes = ['MOBILEPLATFORMAPPLICATION', 'MOBILEDEVICE'];
	const desktopPurposes = ['PLATFORMAPPLICATION', 'PERSONALCOMPUTER'];
	if (!Array.isArray(usePurposes)) {
		throw new SourceDataError('metadataPropertiesInvalid', 'Не удалось прочитать назначение использования конфигурации.');
	}
	let mobileOnly = usePurposes.length > 0;
	usePurposes.forEach((purpose: unknown) => {
		const normalized = typeof purpose === 'string' ? purpose.toUpperCase().replaceAll('_', '') : '';
		if (desktopPurposes.includes(normalized)) {
			mobileOnly = false;
		} else if (!mobilePurposes.includes(normalized)) {
			throw new SourceDataError('metadataPropertiesInvalid', 'Некорректное назначение использования конфигурации.');
		}
	});
	return mobileOnly;
}

function readProperties(dto: Readonly<Record<string, unknown>>, mobile: boolean): CheckedProperty[] {
	return PROPERTIES.flatMap(({ key, label }, index) => {
		if (mobile && (key === 'externalConnection' || key === 'privileged')) { return []; }
		const propertyKey = `commonModule.${key}`;
		const value = dto[key];
		if ((key === 'returnValuesReuse' && isReuse(value)) || (key !== 'returnValuesReuse' && typeof value === 'boolean')) {
			return [{ index, propertyKey, label, value }];
		}
		throw new SourceDataError('metadataPropertiesInvalid', `Не удалось прочитать свойство общего модуля ${propertyKey}.`);
	});
}

export function isCommonModule(type: unknown): boolean {
	if (typeof type !== 'string') { return false; }
	const normalized = type.toLowerCase();
	return normalized === 'commonmodule' || normalized === COMMON_MODULES_DIRECTORY.toLowerCase();
}

function supportsTarget(target: TargetDescriptor): boolean {
	return target.sourceKind === 'metadata' && !target.isSourceRoot &&
		isCommonModule(target.objectType) && !isAdopted(target.objectBelonging);
}

export const commonModuleTypeRule: RuleDefinition = {
	apiVersion: 2,
	id: 'common-module-type',
	version: '1.0.0',
	minPlatformToolsVersion: PLATFORM_TOOLS_VERSION,
	requires: ['read', 'readConfiguration', 'checkCancellation'],
	documentation: `Для **общих модулей**, кроме заимствованных, правило сверяет контексты выполнения, вызов сервера,
глобальность, привилегированный режим и повторное использование возвращаемых значений с 14 профилями.
Для исключительно мобильных конфигураций оно пропускает внешнее соединение и привилегированный режим.

Если подходит хотя бы один профиль, замечания нет независимо от имени модуля. Иначе правило показывает отличия от профиля,
выбранного по самому длинному суффиксу имени на языке конфигурации. По умолчанию профиль серверный.`,
	changes: 'Первый выпуск в формате API 2. Проверка отмены выполняется через контекст до и после чтения. ' +
		'Сохранены 14 профилей, выбор по суффиксу и исключения для мобильных конфигураций.',
	title: 'Некорректный тип общего модуля',
	description: 'Сопоставляет сочетание свойств общего модуля с 14 профилями Code Style. ' +
		'Стандарт 469 описывает основные контексты выполнения и соглашения для специальных разновидностей модулей. ' +
		'Профили учитывают интерпретацию Code Style, а стандарт допускает варианты контекстов и повторного использования. ' +
		'При несовпадении проверка показывает предполагаемый профиль и различия в свойствах.',
	references: [{
		title: '№ 469 — Правила создания общих модулей',
		url: 'https://its.1c.ru/db/content/v8std/src/200/100/i8100469.htm',
		points: ['1.2', '2.1–2.4', '3.2'],
	}],
	area: 'metadata',
	category: 'metadata',
	sourceKinds: ['metadata'],
	prefetch: ['target'],
	defaultEnabled: true,
	defaultSeverity: 'error',
	supportsTarget,
	supportsMetadataObjectType: isCommonModule,
	showSuccessBadge: true,
	async check(context) {
		if (!supportsTarget(context.target)) { return { status: 'skipped' }; }
		context.checkCancellation();
		const { dto } = await context.read();
		context.checkCancellation();
		const rawModule = dto?.commonModule;
		if (!rawModule || typeof rawModule !== 'object' || Array.isArray(rawModule)) {
			throw new SourceDataError('metadataPropertiesInvalid', 'Не удалось прочитать свойства общего модуля.');
		}
		const module = rawModule as Readonly<Record<string, unknown>>;
		if (isAdopted(module.objectBelonging)) { return { status: 'skipped' }; }
		const name = dto?.internalName;
		if (!isCommonModule(dto?.kind) || typeof name !== 'string' || !name.trim()) {
			throw new SourceDataError('metadataPropertiesInvalid', 'Не удалось прочитать свойства общего модуля.');
		}
		const configuration = await context.readConfiguration();
		context.checkCancellation();
		const properties = readProperties(module, isMobileOnly(configuration.usePurposes));
		const violation = findViolation(name, configurationLanguage(configuration.scriptVariant), properties);
		const issues = violation ? [{
			anchor: 'module-properties',
			location: { uri: context.target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
			profileId: violation.profileId,
			profileLabel: violation.profileLabel,
			propertyDifferences: violation.propertyDifferences,
			message: `Общий модуль ${name}: некорректные свойства. Предполагаемый тип — ${violation.profileLabel}. ` +
				violation.propertyDifferences.map((difference) => difference.message).join('; '),
		}] : [];
		return { issues, checkedPropertyKeys: properties.map(({ propertyKey }) => propertyKey) };
	},
};

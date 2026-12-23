function dispatchReport(data, lines, table, ms) {
	lines.push('## Доставка, окно и завершение', '');
	const profile = data.dispatchProfile;
	if (!profile) {
		lines.push('Нет данных о новых границах доставки и окна, задержке таймера Host и GC. Нужна трасса формата 2.', '');
		return;
	}
	const { stages, marks, route, window, gc, timer } = profile;
	lines.push('Маршрут #80 ' + (route.verified ? 'подтверждён' : 'не подтверждён') + '. Прямой обмен данными: ' +
		(route.requestData ?? 'нет данных') + ', результат: ' + (route.resultData ?? 'нет данных') + '. Назначения через диспетчер: ' +
		route.dispatcherAssignments + ', прямые назначения: ' + route.directAssignments + ', порции BSL: ' + route.bslBatches +
		', ответы на промежуточном порту: ' + route.intermediateResponses + '.', '',
		'Сопоставлено физических пересылок · запросы ' + route.sourceRequests + ', ответы ' + route.sourceResponses +
		', результаты ' + route.results + '. Полных пар запрос–ответ — ' + route.sourceRoundTrips + '.', '',
		'Наблюдавшиеся лимиты допуска — ' + (route.admissionLimits.join(', ') || 'нет данных') +
		', зарегистрированных перед стартом горячего прохода — ' + (route.initialDispatcher ? window.initialWorkers : 'нет данных') +
		', пик зарегистрированных доступных диспетчеру Worker — ' + window.peakWorkers + ', пик занятых мест — ' + window.peakWindow + '.', '');
	if ((route.metadataViaHost ?? null) !== null) {
		lines.push('Запросов метаданных через Host — ' + route.metadataViaHost +
			', напрямую в Data — ' + (route.metadataViaData ?? 'маршрут не существовал') + ', из BSL — ' + route.metadataFromBsl +
			'. Метазаданий подготовлено на Host — ' + route.metadataPreparedOnHost + ', Data → диспетчер — ' +
			(route.metadataDirectAssignments ?? 'маршрут не существовал') + '.', '');
	}
	if (route.metadataPayloads) {
		const { sent, received, accepted, assigned, duplicateSends, duplicateReceives } = route.metadataPayloads;
		lines.push('Data → диспетчер · отправлено ' + sent + ', получено ' + received + ', принято ' + accepted +
			', выдано ' + assigned + '. Повторных отправок ' + duplicateSends + ', повторных получений ' + duplicateReceives + '.', '');
	}
	if (route.initialDispatcher === 'warmWorkPending') { lines.push('При начальном снимке диспетчер ещё держал работу прогрева. Начальное состояние окна известно частично.', ''); }
	if (profile.unavailableThreads?.length) { lines.push('Нет трассы потоков ' + profile.unavailableThreads.join(', ') +
		'. Активность в разбиении даёт нижнюю оценку; связи могут быть неполными.', ''); }
	table(['Событие от начала прохода', 'мс'], Object.entries(marks).map(([name, t]) => [name, ms(t)]));
	lines.push('release учитывает выпуски до возврата scanProject. releaseObserved включает наблюдённые поздние выпуски. ' +
		'После возврата зафиксировано ' + profile.releases.afterReturn + ' выпусков, без отметки выпуска осталось ' +
		profile.releases.unobserved + ' допущенных операций.', '');
	lines.push('### Совместные состояния', '',
		'Строки разбивают шкалу на непересекающиеся участки. Активность отмечает границы исполнения в Worker. ' +
		'Свободный Worker доступен диспетчеру для нового назначения. Между окончанием вычисления и освобождением Worker может оставаться назначенным. ' +
		'Полное окно допуска не мешает назначать уже готовые задания. Входящие описания входят в занятые места только после допуска.', '');
	table(['Активных', 'Свободных', 'Мест занято', 'Полное окно', 'Готовая работа', 'Входящий запас', 'мс'],
		Object.entries(window.states).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [...key.split('/'), ms(value)]));
	lines.push('Открытый шаг обнаружения при свободном месте окна — ' + ms(window.discoveryWithSpace) +
		' мс, из них без входящего запаса и готовой работы — ' + ms(window.discoveryNoBacklogWithSpace) +
		' мс. Шаг включает ожидание и возобновление. Чтение и декодирование содержимого приведены в bsl.read, bsl.decode и bsl.decodeHost.', '');
	lines.push('### Границы стадий, мс', '',
		'post — наблюдаемая длительность вызова postMessage. Датчик охватывает всю синхронную работу вызова. delivery — от его возврата до callback. ' +
		'Она включает нативную доставку, десериализацию и планирование. Если callback опередил возврат, delivery равна нулю, а ' +
		'callbackBeforeReturn хранит перекрытие. Длительности отправки и перекрытия складывать нельзя.', '',
		'sourceCall заканчивается возвратом Promise или значения либо выбросом. awaitOutcome заканчивается в существующем продолжении ' +
		'и охватывает ожидание и возобновление. callbackToSettle заканчивается передачей ответа ожидающему Promise. ' +
		'По этой метке нельзя установить момент возобновления логики правила. Пакетные строки считают сообщения целиком.', '',
		'tailOverlap охватывает пересечение интервалов от p95 включительно с индикатором задержки Host и GC. ' +
		'Каждый момент учитывается один раз в пределах столбца. Совпадение во времени не устанавливает причину.', '');
	for (const byRule of [false, true]) {
		if (byRule) { lines.push('#### Запросы по правилам и видам', ''); }
		const groups = Object.entries(stages).filter(([name]) => /^source\..+\/(batch|scalar)\./.test(name) === byRule);
		if (!groups.length) { lines.push('Нет данных.', ''); continue; }
		table(['Стадия', 'Склеено', 'Неполные', 'p50', 'p95', 'p99', 'Макс.', 'Сумма', 'Объединение', 'Хвост ∩ таймер', 'Хвост ∩ GC'],
			groups.map(([name, v]) => [name, v.matched,
				v.unmatched ? Object.entries(v.incomplete).map(([k, n]) => k + ' ' + n).join(', ') : 0,
				...[v.p50, v.p95, v.p99, v.max, v.sum, v.union, v.tailOverlap.timer, v.tailOverlap.gc].map(ms)]));
	}
	const messageOutcomes = Object.entries(profile.requestOutcomes).flatMap(([kind, counts]) =>
		Object.entries(counts).map(([outcome, n]) => [kind, outcome, n]));
	table(['Запрос', 'Исход', 'Сообщения'], messageOutcomes);
	table(['Передача результата', 'Сообщения'], Object.entries(profile.resultOutcomes));
	table(['Исход приёма на Host', 'Операции'], Object.entries(profile.outcomes));
	lines.push('### Таймер Host и GC', '',
		timer ? 'Период таймера — ' + timer.resolutionMs + ' мс. Отмечено callback — ' + timer.samples +
			', пропущено сроков — ' + timer.missed + ', конец шкалы без callback — ' + ms(timer.unobservedTailMs) +
			' мс. Окна дают ориентир по шкале; очередь конкретного сообщения по ним не измеряется.' : 'Таймер Host — нет данных.', '',
		gc ? 'Событий GC Host, пересекающих проход — ' + gc.events + ', начавшихся в проходе — ' + gc.started +
			'. Полуширина интервала привязки часов — ' + ms(gc.uncertaintyMs) + ' мс. Типы GC приведены как коды Node.js.' : 'GC Host — нет данных.', '');
	if (gc?.events) { table(['Тип GC', 'События'], Object.entries(gc.byKind)); }

	lines.push('### Поздние цепочки', '',
		'Задания выбраны по самым поздним наблюдаемым выпускам. Этапы внутри каждой цепочки идут по одной шкале. ' +
		'Последний запрос сопоставлен по заданию; его вклад в ожидание правила не доказан. Зависимость следующего допуска отмечена только при наблюдаемой разблокировке ' +
		'головы очереди. От барьера ветки BSL до возврата scanProject остаются другие ветки и финальная обработка.', '');
	if (!profile.chains.length) { lines.push('Нет полностью сопоставленных поздних цепочек.', ''); }
	for (const chain of profile.chains) {
		lines.push('Операция ' + chain.operation + '. Последний сопоставленный запрос — ' + (chain.requestOnTask ?? 'нет данных') +
			'. Следующий разблокированный допуск — ' + (chain.provenUnblock ?? 'не доказано') +
			'. Связь с барьером — ' + (chain.finishDependency === 'bslDrain' ? 'исчерпан тот же BSL-обход' : 'не доказано') + '.', '');
		table(['От наблюдаемой границы', 'До', 'мс'], chain.segments.map(s => [s.from, s.to, ms(s.ms)]));
		if (chain.missing.length) { table(['Пропущенный участок', 'Причина'], chain.missing.map(s => [s.from + ' → ' + s.to, s.reason])); }
		lines.push('Общие границы от начала прохода · маршруты завершены к ' + ms(chain.sharedFinish.routesSettled) +
			' мс, scanProject вернулся к ' + ms(chain.sharedFinish.scanReturned) +
			' мс. Общий хвост к длительностям этого задания не отнесён.', '');
	}
	const tails = ['source.request.delivery', 'source.response.delivery', 'result.delivery', 'operation.accept', 'operation.readyToAssignment']
		.filter(name => stages[name]?.matched).sort((a, b) => stages[b].p99 - stages[a].p99);
	if (tails.length) { lines.push('Следующий участок для анализа — ' + tails[0] + ' с p99 ' + ms(stages[tails[0]].p99) +
		' мс среди наблюдаемых границ доставки, приёма и назначения. Одна трасса и пересечения не устанавливают причину или ожидаемую экономию.', ''); }
}

module.exports = { dispatchReport };

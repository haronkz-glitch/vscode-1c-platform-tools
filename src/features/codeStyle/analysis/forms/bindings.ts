import type { FormBindingEvidence, FormBindingFact, FormFactState } from '../../contracts/form';
import type { FormModuleFacts } from './moduleFacts';

export const staticName = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const guid = /^\{?[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\}?$/iu;
export async function resolveBinding(
	e: FormBindingEvidence,
	moduleFacts: () => Promise<FormModuleFacts>,
): Promise<FormBindingFact> {
	const result = (status: FormFactState, reason?: string): FormBindingFact => ({
		key: e.key,
		bindingKey: e.bindingKey,
		bindingKind: e.bindingKind,
		reference: e.reference,
		ownerKey: e.ownerKey,
		ownerKind: e.ownerKind,
		ownerName: e.ownerName,
		eventName: e.eventName,
		status,
		...(reason && { reason }),
	});
	if (e.referenceUnknown) {
		return result('unknown', 'Парсер не вернул скалярное имя записанной связи.');
	}
	const ref = e.reference;
	if (e.bindingKind === 'localCommand') {
		const local = /^Form\.Command\.([^.]+)$/iu.exec(ref);
		if (!local || !staticName.test(local[1])) {
			return /^(?:Form\.StandardCommand|Form\.Item\.[^.]+\.StandardCommand|StandardCommand|Object\.StandardCommand|CommonCommand)\./iu.test(ref)
				? result('ignored')
				: result('unknown', 'Пространство имён команды не подтверждено.');
		}
		if (e.targetPresent) {
			return result('present');
		}
		if (!e.closed || e.targetPresent !== false) {
			return result('unknown', 'Состав команд формы не подтверждён.');
		}
		return (await moduleFacts()).commandCanChange(local[1], e.ownerName)
			? result('unknown', 'Команда или привязка может изменяться программно.')
			: result('missing');
	}
	if (guid.test(ref) || (e.bindingKind === 'event' && guid.test(e.eventName ?? ''))) {
		return result('ignored');
	}
	if (!staticName.test(ref)) {
		return result('unknown', 'Ссылка не является статическим именем локальной процедуры.');
	}
	const m = await moduleFacts();
	if (m.hasProcedure(ref)) {
		return result('present');
	}
	if (!e.closed || m.handlerCanChange(e.ownerKind, e.ownerName)) {
		return result('unknown', 'Не исключён унаследованный или программный обработчик.');
	}
	return result('missing');
}

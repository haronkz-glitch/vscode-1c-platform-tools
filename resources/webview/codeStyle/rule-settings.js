(function () {
	const vscode = acquireVsCodeApi();
	const content = document.getElementById('content');
	const project = document.getElementById('project');
	const rule = document.getElementById('rule');
	const origin = document.getElementById('origin');
	const fields = document.getElementById('fields');
	const status = document.getElementById('status');
	const back = document.getElementById('back');
	const save = document.getElementById('save');
	const selects = new Map();
	let sessionId;

	function createField(field) {
		const select = document.createElement('select');
		select.id = field.key;
		for (const choice of field.options) {
			const option = document.createElement('option');
			option.value = choice.value;
			option.textContent = choice.label;
			select.append(option);
		}
		select.addEventListener('change', () => {
			vscode.postMessage({ type: 'change', sessionId, key: field.key, value: select.value });
		});

		const label = document.createElement('label');
		label.htmlFor = select.id;
		label.textContent = field.label;
		const row = document.createElement('div');
		row.className = 'field';
		row.append(label, select);
		fields.append(row);
		selects.set(field.key, select);
	}

	window.addEventListener('message', ({ data: state }) => {
		if (state?.type !== 'state') {
			return;
		}
		if (sessionId !== state.sessionId) {
			sessionId = state.sessionId;
			fields.replaceChildren();
			selects.clear();
			for (const field of state.fields) {
				createField(field);
			}
		}

		project.textContent = `Проект: ${state.projectName}`;
		rule.textContent = state.ruleTitle;
		origin.textContent = state.origin === 'builtin' ? 'Предопределённое правило' : 'Пользовательское правило';
		for (const field of state.fields) {
			const select = selects.get(field.key);
			select.value = field.value;
			select.disabled = state.saving || !field.editable;
		}

		const message = state.saving ? 'Сохранение…' : state.error ??
			(state.dirty ? 'Есть несохранённые изменения' : 'Все изменения сохранены');
		if (status.textContent !== message) {
			status.textContent = message;
		}
		status.classList.toggle('error', Boolean(state.error) && !state.saving);
		save.disabled = state.saving || !state.dirty;
		back.disabled = state.saving;
		content.hidden = false;
	});

	back.addEventListener('click', () => vscode.postMessage({ type: 'back', sessionId }));
	save.addEventListener('click', () => vscode.postMessage({ type: 'save', sessionId }));
	vscode.postMessage({ type: 'ready' });
}());

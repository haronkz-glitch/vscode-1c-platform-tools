(function () {
	const vscode = acquireVsCodeApi();
	const content = document.getElementById('content');
	const project = document.getElementById('project');
	const rule = document.getElementById('rule');
	const origin = document.getElementById('origin');
	const fields = document.getElementById('fields');
	const options = document.getElementById('options');
	const optionFields = document.getElementById('options-fields');
	const status = document.getElementById('status');
	const back = document.getElementById('back');
	const save = document.getElementById('save');
	const selects = new Map();
	const controls = new Map();
	let sessionId;
	let editId;
	let pendingEdit = 0;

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

	function createOption(field) {
		const control = document.createElement(field.type === 'enum' ? 'select' : 'input');
		control.id = 'option-' + field.key;
		if (field.type === 'enum') {
			for (const value of field.choices) {
				const choice = document.createElement('option');
				choice.value = choice.textContent = value;
				control.append(choice);
			}
		} else {
			control.type = { boolean: 'checkbox', number: 'number', string: 'text' }[field.type];
			if (field.type === 'number') {
				control.step = field.integer ? '1' : 'any';
				if (field.min !== undefined) { control.min = field.min; }
				if (field.max !== undefined) { control.max = field.max; }
			}
		}
		const event = field.type === 'string' || field.type === 'number' ? 'input' : 'change';
		control.addEventListener(event, () => {
			const message = { type: 'optionChange', sessionId, key: field.key, editId: ++editId,
				value: field.type === 'boolean' ? control.checked : control.value };
			pendingEdit = editId;
			if (field.type === 'number') {
				message.valueAsNumber = Number.isFinite(control.valueAsNumber) ? control.valueAsNumber : null;
			}
			vscode.postMessage(message);
		});

		const label = document.createElement('label');
		label.htmlFor = control.id;
		label.textContent = field.label;
		const row = document.createElement('div');
		row.className = 'field';
		row.append(label, control);
		const error = document.createElement('span');
		error.id = control.id + '-error';
		error.className = 'error';
		error.hidden = true;
		const descriptions = [error.id];
		if (field.description) {
			const help = document.createElement('span');
			help.id = control.id + '-help';
			help.className = 'help';
			help.textContent = field.description;
			row.append(help);
			descriptions.unshift(help.id);
		}
		control.setAttribute('aria-describedby', descriptions.join(' '));
		row.append(error);
		optionFields.append(row);
		controls.set(field.key, { control, error });
	}

	window.addEventListener('message', ({ data: state }) => {
		if (state?.type !== 'state') {
			return;
		}
		if (sessionId !== state.sessionId) {
			sessionId = state.sessionId;
			editId = state.editId;
			pendingEdit = 0;
			fields.replaceChildren();
			selects.clear();
			for (const field of state.fields) {
				createField(field);
			}
			optionFields.replaceChildren();
			controls.clear();
			for (const field of state.options) { createOption(field); }
			options.hidden = state.options.length === 0;
		}

		project.textContent = `Проект: ${state.projectName}`;
		rule.textContent = state.ruleTitle;
		origin.textContent = state.origin === 'builtin' ? 'Предопределённое правило' : 'Пользовательское правило';
		for (const field of state.fields) {
			const select = selects.get(field.key);
			select.value = field.value;
			select.disabled = state.saving || !field.editable;
		}

		// An earlier echo can arrive while the next keystroke is already on screen.
		if (state.saving || state.editId >= pendingEdit) {
			pendingEdit = 0;
			for (const field of state.options) {
				const { control, error } = controls.get(field.key);
				if (field.type === 'boolean') {
					control.checked = field.value;
				} else if (control.value !== String(field.value) &&
					!(field.type === 'number' && document.activeElement === control && control.valueAsNumber === field.value)) {
					control.value = field.value;
				}
				control.disabled = state.saving;
				control.setAttribute('aria-invalid', String(Boolean(field.error)));
				error.textContent = field.error ?? '';
				error.hidden = !field.error;
			}
		}

		const message = state.saving ? 'Сохранение…' : state.error ??
			(state.dirty ? 'Есть несохранённые изменения' : 'Все изменения сохранены');
		if (status.textContent !== message) {
			status.textContent = message;
		}
		status.classList.toggle('error', Boolean(state.error) && !state.saving);
		save.disabled = state.saving || state.invalid || !state.dirty;
		back.disabled = state.saving;
		content.hidden = false;
	});

	back.addEventListener('click', () => vscode.postMessage({ type: 'back', sessionId }));
	save.addEventListener('click', () => vscode.postMessage({ type: 'save', sessionId }));
	vscode.postMessage({ type: 'ready' });
}());

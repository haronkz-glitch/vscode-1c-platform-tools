const originalPropertyTitles = new WeakMap();

function renderPropertyDiagnostic(control, diagnostic) {
	if (diagnostic) {
		if (!originalPropertyTitles.has(control)) {
			originalPropertyTitles.set(control, control.getAttribute('title'));
		}
		const original = originalPropertyTitles.get(control);
		const tooltip = original ?? control.parentElement?.closest('[title]')?.getAttribute('title');
		const details = diagnostic.state === 'valid' ? '' : '\nПодробнее в панели «1С: Code Style» → «Ошибки».';
		control.dataset.codeStyle = diagnostic.state;
		control.title = (tooltip ? `${tooltip}\n${diagnostic.tooltip}` : diagnostic.tooltip) + details;
	} else if (originalPropertyTitles.has(control)) {
		const original = originalPropertyTitles.get(control);
		originalPropertyTitles.delete(control);
		delete control.dataset.codeStyle;
		if (original === null) {
			control.removeAttribute('title');
		} else {
			control.setAttribute('title', original);
		}
	}
}

function diagnosticAttribute(propertyKey) {
	return propertyKey ? ` data-property-diagnostic="${propertyKey.replace(/[&"<]/g, (char) => ({
		'&': '&amp;', '"': '&quot;', '<': '&lt;',
	})[char])}"` : '';
}

function savedStructureDiagnosticKey(row, parent) {
	return !row.deleted && row.name === row.originalName &&
		(!parent || (!parent.deleted && parent.name === parent.originalName)) ? row.propertyKey : undefined;
}

function samePaletteDiagnosticTarget(a, b) {
	return a && b && a.projectKey === b.projectKey && a.uri === b.uri &&
		a.sourceKey === b.sourceKey && a.targetKey === b.targetKey && a.propertyKey === b.propertyKey;
}

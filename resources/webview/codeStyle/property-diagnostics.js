function renderPropertyDiagnostic(control, diagnostic) {
	if (diagnostic) {
		control.dataset.codeStyle = diagnostic.state;
		control.title = diagnostic.tooltip;
	} else if (control.dataset.codeStyle) {
		delete control.dataset.codeStyle;
		control.removeAttribute('title');
	}
}

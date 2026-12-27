'use strict';
const assert = require('node:assert/strict');

module.exports = {
    apiVersion: 3, id: 'test-form-slices', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev23',
    title: 'Проекции формы', description: 'Проверка общего API формы', documentation: 'Тест', changes: 'Тест',
    area: 'forms', category: 'reliability', defaultEnabled: true, defaultSeverity: 'warning',
    sourceKinds: ['form'], requires: ['analyzeForm'],
    options: { mode: {type: 'string', default: 'batch'} },
    async check(context) {
        const mode = context.settings.options.mode;
        const select = mode === 'invalid' ? [{section: 'items', fields: ['notAField']}] : mode === 'empty' ? [] :
            mode === 'none' ? [{ section: 'items', filter: {names: []} }] :
            mode === 'miss' ? [{ section: 'commands', filter: {names: ['NotACommand']} }] :
            [
                {section: 'items', fields: ['properties'], filter: {names: ['save', 'SAVE', 'Close'], types: ['Button'], propertyNames: ['Visible']}},
                {section: 'attributes', fields: [], filter: {names: ['Title']}},
                {section: 'items', fields: [], filter: {names: ['SAVE']}},
                {section: 'items', fields: [], filter: {names: ['Save'], types: ['InputField']}},
            ];
        const result = await context.analyzeForm({select});
        assert.equal(result.sourceKey, context.target.sourceKey);
        assert.equal(result.targetKey, context.target.targetKey);
        assert.equal(result.version, context.sourceVersion);
        assert.ok(Object.isFrozen(result));
        assert.ok(Object.isFrozen(result.parts));
        assert.deepEqual(result.parts.map(p => p.section), select.map(p => p.section));
        if (mode === 'batch') {
            assert.deepEqual(result.parts[0].records.map(r => r.name).sort(), ['Close', 'Save']);
            assert.deepEqual(result.parts[0].records.find(r => r.name === 'Save').properties, {Visible: 'true'});
            assert.deepEqual(result.parts[1].records.map(r => r.name), ['Title']);
            assert.equal(result.parts[2].records[0].key, result.parts[0].records.find(r => r.name === 'Save').key);
            assert.ok(!('properties' in result.parts[2].records[0]));
            assert.deepEqual(result.parts[3].records, []);
            assert.notEqual(result.parts[3].coverage.requested?.[0].status, 'absent', 'A button filtered out by type is not an absent name');
        } else {
            assert.ok(result.parts.every(part => !part.records.length));
        }
        return [];
    },
};

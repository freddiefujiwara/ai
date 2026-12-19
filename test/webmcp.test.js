import { describe, it, expect, vi } from 'vitest';
import { getModelContext, registerWebMcpTools } from '../src/webmcp.js';

function fakeModelContext() {
  return {
    tools: [],
    options: [],
    registerTool(tool, options) {
      this.tools.push(tool);
      this.options.push(options);
    },
  };
}

describe('WebMCP helper', () => {
  it('does nothing when the browser has no modelContext', () => {
    expect(getModelContext({ document: {}, navigator: {} })).toBeNull();
    expect(getModelContext({ navigator: { modelContext: {} } })).toBeNull();
    expect(getModelContext(null)).toBeNull();
    expect(registerWebMcpTools([{ name: 'x' }], { scope: {} })).toBeNull();
    // jsdom has no modelContext either.
    expect(registerWebMcpTools([{ name: 'x' }])).toBeNull();
  });

  it('prefers document.modelContext over navigator.modelContext', () => {
    const fromDocument = fakeModelContext();
    const fromNavigator = fakeModelContext();
    expect(getModelContext({ document: { modelContext: fromDocument }, navigator: { modelContext: fromNavigator } })).toBe(fromDocument);
    expect(getModelContext({ document: {}, navigator: { modelContext: fromNavigator } })).toBe(fromNavigator);
  });

  it('registers every tool and unregisters them through abort', () => {
    const mc = fakeModelContext();
    const outer = new AbortController();
    const controller = registerWebMcpTools([{ name: 'a' }, { name: 'b' }], { scope: { document: { modelContext: mc } }, signal: outer.signal });
    expect(mc.tools.map((t) => t.name)).toEqual(['a', 'b']);
    expect(mc.options[0].signal.aborted).toBe(false);
    outer.abort();
    expect(controller.signal.aborted).toBe(true);
    expect(mc.options[1].signal.aborted).toBe(true);
  });

  it('starts aborted when the given signal is already aborted', () => {
    const already = new AbortController();
    already.abort();
    const controller = registerWebMcpTools([{ name: 'a' }], { scope: { navigator: { modelContext: fakeModelContext() } }, signal: already.signal });
    expect(controller.signal.aborted).toBe(true);
  });

  it('keeps registering the other tools when one fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registered = [];
    const mc = {
      registerTool(tool) {
        if (tool.name === 'sync') throw new Error('no');
        if (tool.name === 'async') return Promise.reject(new Error('later'));
        registered.push(tool.name);
        return undefined;
      },
    };
    registerWebMcpTools([{ name: 'sync' }, { name: 'async' }, { name: 'ok' }], { scope: { document: { modelContext: mc } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(registered).toEqual(['ok']);
    expect(warn.mock.calls.map((c) => c[1])).toEqual(['sync', 'async']);
    warn.mockRestore();
  });
});

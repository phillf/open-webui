#!/usr/bin/env python3
"""Offline unit tests for dynamic-options resolver invocation (utils/plugin.py).

Covers open-webui#5: resolvers whose signature accepts __request__ receive
the caller's request object; resolvers that do not accept it are unaffected.
Also pins the pre-existing __user__/user behaviour, the signature-guarded
injection contract, and the log-and-skip error posture.

The real open_webui package cannot be imported in a bare environment (its
__init__ pulls in typer/uvicorn, and plugin.py pulls in env/models), so this
test loads plugin.py directly from its file path with stubbed dependencies.
No network, no third-party packages, stdlib only. Run from the repository
root:

    python3 backend/tests/test_plugin_valves_options.py
"""
import importlib.util
import sys
import types
import unittest
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
PLUGIN_PATH = BACKEND / 'open_webui' / 'utils' / 'plugin.py'

NOT_PASSED = object()  # unique sentinel: resolver default marks "not passed"


def _load_plugin_module():
    """Load open_webui/utils/plugin.py with its heavy deps stubbed."""

    def stub(name, **attrs):
        mod = types.ModuleType(name)
        for key, value in attrs.items():
            setattr(mod, key, value)
        sys.modules[name] = mod

    for name in ('open_webui', 'open_webui.utils', 'open_webui.models'):
        stub(name)
    stub(
        'open_webui.env',
        ENABLE_FUNCTIONS=True,
        ENABLE_PIP_INSTALL_FRONTMATTER_REQUIREMENTS=False,
        ENABLE_TOOLS=True,
        OFFLINE_MODE=False,
        PIP_OPTIONS=[],
        PIP_PACKAGE_INDEX_OPTIONS={},
    )
    stub('open_webui.models.config', Config=object)
    stub('open_webui.models.functions', FunctionModel=object, Functions=object)
    stub('open_webui.models.tools', Tools=object)

    # fastapi is only used for HTTPException in this module; stub it so the
    # test stays stdlib-only.
    fastapi = types.ModuleType('fastapi')
    fastapi.HTTPException = type('HTTPException', (Exception,), {})
    sys.modules['fastapi'] = fastapi

    spec = importlib.util.spec_from_file_location(
        'open_webui.utils.plugin', PLUGIN_PATH
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


plugin = _load_plugin_module()
resolve_valves_schema_options = plugin.resolve_valves_schema_options

CALLS = []


class _FieldInfo:
    def __init__(self, options):
        self.json_schema_extra = {'input': {'type': 'select', 'options': options}}


class _FakeValves:
    """Minimal stand-in for a Valves class (no pydantic required)."""

    model_fields = {
        'endpoint': _FieldInfo('endpoint_options'),
        'static': _FieldInfo(['a', 'b']),
        'plain': _FieldInfo('plain_options'),
        'bare': _FieldInfo('bare_options'),
        'boom': _FieldInfo('boom_options'),
    }

    @classmethod
    def endpoint_options(cls, __user__=None, __request__=NOT_PASSED):
        CALLS.append(('endpoint', __user__, __request__))
        return [{'value': 'v1', 'label': 'V1'}]

    @classmethod
    def plain_options(cls):
        CALLS.append(('plain',))
        return [{'value': 'p1', 'label': 'P1'}]

    @classmethod
    def bare_options(cls, request=None):
        CALLS.append(('bare', request))
        return [{'value': 'b1', 'label': 'B1'}]

    @classmethod
    def boom_options(cls):
        CALLS.append(('boom',))
        raise RuntimeError('resolver exploded')


class _FakeUser:
    def model_dump(self):
        return {'id': 'u1', 'role': 'user'}


def _schema():
    return {
        'properties': {
            'endpoint': {'type': 'string'},
            'static': {'type': 'string'},
            'plain': {'type': 'string'},
            'bare': {'type': 'string'},
            'boom': {'type': 'string'},
        }
    }


class ResolverRequestInjectionTests(unittest.TestCase):
    def setUp(self):
        CALLS.clear()

    def test_request_injected_when_signature_accepts_it(self):
        request = object()
        schema = resolve_valves_schema_options(
            _FakeValves, _schema(), user=None, request=request
        )
        self.assertIn(('endpoint', None, request), CALLS)
        self.assertEqual(
            schema['properties']['endpoint']['input']['options'],
            [{'value': 'v1', 'label': 'V1'}],
        )

    def test_request_none_is_not_passed(self):
        resolve_valves_schema_options(
            _FakeValves, _schema(), user=None, request=None
        )
        endpoint_calls = [c for c in CALLS if c[0] == 'endpoint']
        self.assertEqual(len(endpoint_calls), 1)
        # The guard must skip injection entirely; the resolver default marks
        # "not passed", so __request__ must still be NOT_PASSED.
        self.assertIs(endpoint_calls[0][2], NOT_PASSED)

    def test_resolver_without_request_param_unaffected(self):
        schema = resolve_valves_schema_options(
            _FakeValves, _schema(), user=None, request=object()
        )
        self.assertIn(('plain',), CALLS)
        self.assertEqual(
            schema['properties']['plain']['input']['options'],
            [{'value': 'p1', 'label': 'P1'}],
        )

    def test_bare_request_param_is_not_injected(self):
        # Only the __request__ name is injected; a resolver declaring a bare
        # `request` parameter keeps its own default (documented decision).
        resolve_valves_schema_options(
            _FakeValves, _schema(), user=None, request=object()
        )
        self.assertIn(('bare', None), CALLS)

    def test_user_still_passed_alongside_request(self):
        user = _FakeUser()
        request = object()
        resolve_valves_schema_options(_FakeValves, _schema(), user, request)
        self.assertIn(('endpoint', {'id': 'u1', 'role': 'user'}, request), CALLS)

    def test_static_list_options_passthrough(self):
        schema = resolve_valves_schema_options(
            _FakeValves, _schema(), user=None, request=object()
        )
        self.assertEqual(
            schema['properties']['static']['input']['options'], ['a', 'b']
        )

    def test_resolver_errors_logged_not_silent(self):
        with self.assertLogs('open_webui.utils.plugin', level='WARNING') as cap:
            schema = resolve_valves_schema_options(
                _FakeValves, _schema(), user=None, request=object()
            )
        self.assertIn(('boom',), CALLS)
        self.assertTrue(any('boom' in line for line in cap.output))
        # The failed property keeps no resolved options and does not crash.
        self.assertNotIn('options', schema['properties']['boom'].get('input', {}))

    def test_schema_without_properties_unchanged(self):
        schema = {'title': 'x'}
        self.assertIs(
            resolve_valves_schema_options(
                _FakeValves, schema, user=None, request=object()
            ),
            schema,
        )


if __name__ == '__main__':
    unittest.main(verbosity=2)

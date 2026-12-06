import { test } from 'node:test'
import assert from 'node:assert/strict'
import { concreteModel, LATEST, modelClass, resolveModel } from './models.js'

test('a class runs on its newest model', () => {
  assert.equal(concreteModel('opus'), LATEST.opus)
  assert.equal(concreteModel('haiku'), LATEST.haiku)
})

test('an id with an older version follows its class', () => {
  assert.equal(concreteModel('claude-opus-5'), LATEST.opus)
  assert.equal(concreteModel('claude-sonnet-5'), LATEST.sonnet)
  assert.equal(concreteModel('claude-haiku-4-5-20251001'), LATEST.haiku)
})

test('gateway, local and unknown ids pass through', () => {
  assert.equal(concreteModel('anthropic/claude-opus-5'), 'anthropic/claude-opus-5')
  assert.equal(concreteModel('local:gemma'), 'local:gemma')
  assert.equal(concreteModel('local:opus'), 'local:opus')
  assert.equal(modelClass('openai/gpt-x'), null)
})

test('a conversation with no model runs on a concrete default', () => {
  assert.match(resolveModel(null), /^claude-opus-/)
})

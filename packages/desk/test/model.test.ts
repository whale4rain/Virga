import { expect, it } from 'vitest'
import { modelProblem } from '../src/index.js'

it('tells a provider refusing the account from a passing failure', () => {
  expect(modelProblem('LLM request failed with status 402')).toBe('credit')
  expect(modelProblem('{"error":{"message":"Insufficient Balance"}}')).toBe('credit')
  expect(modelProblem('You exceeded your current quota, please check your plan and billing details')).toBe('credit')
  expect(modelProblem('LLM request failed with status 401')).toBe('key')
  expect(modelProblem('Incorrect API key provided')).toBe('key')
  expect(modelProblem('LLM request failed with status 503')).toBeUndefined()
  expect(modelProblem('LLM request aborted: socket hang up')).toBeUndefined()
  expect(modelProblem(undefined)).toBeUndefined()
})

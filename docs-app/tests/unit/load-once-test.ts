import { module, test } from 'qunit'
import { loadOnce } from 'docs-app/load-once'

module('Unit | loadOnce', function () {
  test('calls the loader one time, also for two calls at the same time', async function (assert) {
    let calls = 0
    const load = loadOnce(() => Promise.resolve(++calls))
    assert.deepEqual(await Promise.all([load(), load()]), [1, 1])
    assert.strictEqual(await load(), 1)
  })

  test('calls the loader again after a failure', async function (assert) {
    let calls = 0
    const load = loadOnce(() =>
      ++calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve('guide'),
    )
    await assert.rejects(load(), /offline/)
    assert.strictEqual(await load(), 'guide')
  })
})

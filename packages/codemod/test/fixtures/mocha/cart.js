const { expect } = require('chai')

const calls = []
const total = (items) => items.reduce((a, b) => a + b, 0)

describe('cart', function () {
  this.timeout(4000)
  let items
  let db

  before(function () {
    db = { open: true }
    calls.push('before')
  })
  after(function () {
    db.open = false
  })
  beforeEach('fill the cart', function () {
    this.user = { name: 'ada' }
    items = [1, 2]
    calls.push('outer beforeEach')
  })
  afterEach(() => {
    calls.push('outer afterEach')
  })

  it('sums prices', function () {
    this.slow(100)
    expect(total(items)).to.equal(3)
  })

  it('sees the database opened once', () => {
    expect(db.open).to.be.true
    expect(calls.filter((c) => c === 'before')).to.have.length(1)
  })

  it('waits with a callback', function (done) {
    setTimeout(() => {
      expect(items).to.deep.equal([1, 2])
      done()
    }, 5)
  })

  it('shares values through this', function () {
    expect(this.user.name).to.equal('ada')
  })

  it('allows a slow check', function () {
    this.timeout(9000)
    expect(items).to.include(2)
  })

  context('when an item is added', function () {
    before(function () {
      this.store = 'main'
    })
    beforeEach(function () {
      items.push(3)
      calls.push('inner beforeEach')
    })
    afterEach(function () {
      calls.push('inner afterEach')
    })

    specify('the total includes it', function () {
      expect(total(items)).to.equal(6)
    })

    specify('sees its own and the outer this values', function () {
      expect([this.store, this.user.name]).to.deep.equal(['main', 'ada'])
    })

    specify('hooks run in Mocha order', function () {
      expect(calls.slice(-4)).to.deep.equal(['inner afterEach', 'outer afterEach', 'outer beforeEach', 'inner beforeEach'])
    })
  })

  xit('applies coupons', function () {})
  it.skip('charges shipping', function () {})
  it('charges tax')

  describe.skip('gift cards', function () {
    it('redeems a card', function () {
      throw new Error('a skipped suite must not run')
    })
  })
})

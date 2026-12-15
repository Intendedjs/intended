import { intent } from 'intended'

const pause = () => new Promise((done) => setTimeout(done, 50))

intent('slow one').given('a pause', pause).then('it finished', () => {})
intent('slow two').given('a pause', pause).then('it finished', () => {})

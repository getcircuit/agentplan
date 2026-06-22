import { mount } from 'svelte'
import App from './App.svelte'
import './app.css'
import { store } from './store.svelte'

const app = mount(App, { target: document.getElementById('app')! })

store.load()

export default app

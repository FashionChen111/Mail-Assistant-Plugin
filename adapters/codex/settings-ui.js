import React from 'react'
import { createRoot } from 'react-dom/client'

window.__ModuleLoader__ = {
  load({ factory }) {
    const client = factory(() => React)
    document.documentElement.lang = navigator.language
    createRoot(document.getElementById('mail-assistant')).render(client.standalonePanel(navigator.language))
    delete window.__ModuleLoader__
  },
}

void import('../../client.js')

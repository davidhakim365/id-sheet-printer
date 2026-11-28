import { useState } from 'react'
import type { AppTab } from './AppTabs'
import BulkIds from './BulkIds'
import PageDesign from './PageDesign'
import PrintSheets from './PrintSheets'
import PrivateLife from './PrivateLife'
import './App.css'

export default function App() {
  const [tab, setTab] = useState<AppTab>('print')

  if (tab === 'bulk') {
    return <BulkIds tab={tab} onTab={setTab} />
  }

  if (tab === 'design') {
    return <PageDesign tab={tab} onTab={setTab} />
  }

  if (tab === 'private') {
    return <PrivateLife tab={tab} onTab={setTab} />
  }

  return <PrintSheets tab={tab} onTab={setTab} />
}

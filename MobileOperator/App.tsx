import './global.css'
import React from 'react'
import { StatusBar, useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { AuthProvider } from './src/auth/AuthContext'
import { InstalledAppProvider, type InstalledApp } from './src/lib/appVersion'
import { RootNavigator } from './src/navigation/RootNavigator'

function App({ appVersion, appInstalledAt }: InstalledApp) {
  const installed = React.useMemo(
    () => ({ appVersion, appInstalledAt }),
    [appVersion, appInstalledAt],
  )
  const isDarkMode = useColorScheme() === 'dark'

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />
        <InstalledAppProvider value={installed}>
          <AuthProvider>
            <RootNavigator />
          </AuthProvider>
        </InstalledAppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

export default App

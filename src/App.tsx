import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { RecordTab } from '@/components/RecordTab'
import { AboutTab } from '@/components/AboutTab'
import { Video, Info } from 'lucide-react'

export default function App() {
  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto w-full max-w-2xl px-4 py-6">
        <Tabs defaultValue="record">
          <TabsList className="grid w-full grid-cols-2 mb-6">
            <TabsTrigger value="record" className="flex items-center gap-1.5 text-xs sm:text-sm">
              <Video className="h-4 w-4" />
              <span>Record</span>
            </TabsTrigger>
            <TabsTrigger value="about" className="flex items-center gap-1.5 text-xs sm:text-sm">
              <Info className="h-4 w-4" />
              <span>About</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="record">
            <RecordTab />
          </TabsContent>

          <TabsContent value="about">
            <AboutTab />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

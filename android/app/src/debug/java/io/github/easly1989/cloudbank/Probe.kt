package io.github.easly1989.cloudbank

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** Test builds only: books a system job, which the tests on the emulator then run. */
class ProbeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val job = JobInfo.Builder(1, ComponentName(context, ProbeJob::class.java))
        context.getSystemService(JobScheduler::class.java)
            .schedule(job.setMinimumLatency(TimeUnit.DAYS.toMillis(1)).build())
    }
}

/** Uses the server for two seconds and writes the outcome in the file "probe". */
class ProbeJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread {
            val server = (application as App).server
            val outcome = try {
                server.start("job")
                Thread.sleep(2_000)
                "ok"
            } catch (e: Exception) {
                "$e"
            }
            server.stop("job")
            File(filesDir, "probe").writeText(outcome)
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = false
}

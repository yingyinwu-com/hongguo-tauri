#!/usr/bin/env python3
"""为 Tauri 生成的 Android 工程注入 Media3/ExoPlayer 原生硬解播放层。

作用：
1. 开启 android:usesCleartextTraffic="true"，支持本地 127.0.0.1 流媒体代理。
2. 注册 NativePlayerActivity（ExoPlayer / Media3），直接调用系统 MediaCodec
   硬件解码器，全处理器（天玑 / 骁龙 / 麒麟 / Exynos / 展锐等）硬解 HEVC。
3. 在 MainActivity 注入 @JavascriptInterface（window.HongguoNativePlayer），
   支持前端无缝拉起原生播放器并接收进度、倍速、上一集/下一集与播完回调。
"""

from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ANDROID_DIR = ROOT / "src-tauri" / "gen" / "android"
APP_DIR = ANDROID_DIR / "app"
MANIFEST_PATH = APP_DIR / "src" / "main" / "AndroidManifest.xml"
JAVA_ROOT = APP_DIR / "src" / "main" / "java"

MEDIA3_VERSION = "1.5.1"

NATIVE_PLAYER_ACTIVITY_TEMPLATE = """package __PACKAGE__

import android.app.Activity
import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.util.Rational
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView

class NativePlayerActivity : AppCompatActivity() {

    private var player: ExoPlayer? = null
    private lateinit var playerView: PlayerView
    private lateinit var loadingView: ProgressBar
    private lateinit var gestureHud: TextView
    private lateinit var topBar: LinearLayout
    private lateinit var speedBtn: TextView
    private lateinit var fitBtn: TextView

    private val hideGestureHudRunnable = Runnable {
        if (::gestureHud.isInitialized) gestureHud.visibility = View.GONE
    }

    private var currentSpeed: Float = 1.0f
    private var fitMode: String = "contain"
    private var isLandscape: Boolean = false
    private var isTvDevice: Boolean = false
    private var hasPrev: Boolean = false
    private var hasNext: Boolean = false
    private var currentUrl: String = ""
    private var resultSent: Boolean = false
    private var videoWidth: Int = 16
    private var videoHeight: Int = 9
    private var hideControlsInitially: Boolean = true
    private var initialHideDone: Boolean = false
    private var audioRecoveryCount: Int = 0
    private var audioRecoverRunnable: Runnable? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val autoHideRunnable = Runnable { hideAllControls() }
    private val resetAudioRecoveryRunnable = Runnable { audioRecoveryCount = 0 }
    private val speeds = floatArrayOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f, 2.5f, 3.0f)

    private fun detectAndroidTv(): Boolean {
        val uiMode = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        val isTvMode = uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
        val hasLeanback = packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
        return isTvMode || hasLeanback
    }

    @OptIn(UnstableApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemBars()

        currentUrl = intent.getStringExtra(EXTRA_URL).orEmpty()
        val title = intent.getStringExtra(EXTRA_TITLE).orEmpty()
        val subtitle = intent.getStringExtra(EXTRA_SUBTITLE).orEmpty()
        val startPosMs = intent.getLongExtra(EXTRA_START_POS_MS, 0L)
        currentSpeed = intent.getFloatExtra(EXTRA_SPEED, 1.0f).coerceIn(0.75f, 3.0f)
        fitMode = intent.getStringExtra(EXTRA_FIT_MODE) ?: "contain"
        hasPrev = intent.getBooleanExtra(EXTRA_HAS_PREV, false)
        hasNext = intent.getBooleanExtra(EXTRA_HAS_NEXT, false)
        isTvDevice = intent.getBooleanExtra(EXTRA_IS_TV, false) || detectAndroidTv()
        hideControlsInitially = intent.getBooleanExtra(EXTRA_HIDE_CONTROLS, true)

        val wantLandscape = intent.getBooleanExtra(EXTRA_LANDSCAPE, false)
        if (isTvDevice || wantLandscape) {
            isLandscape = true
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) {
            isLandscape = true
        }

        if (currentUrl.isBlank()) {
            finishWithAction("error", "无效的播放地址")
            return
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
        }

        playerView = PlayerView(this).apply {
            setBackgroundColor(Color.BLACK)
            useController = true
            controllerAutoShow = false
            controllerShowTimeoutMs = 3000
            controllerHideOnTouch = true
            setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
            resizeMode = if (fitMode == "cover") {
                AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            } else {
                AspectRatioFrameLayout.RESIZE_MODE_FIT
            }
            setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { visibility ->
                if (visibility == View.VISIBLE) {
                    topBar.visibility = View.VISIBLE
                    mainHandler.removeCallbacks(autoHideRunnable)
                    mainHandler.postDelayed(autoHideRunnable, 3000L)
                } else {
                    mainHandler.removeCallbacks(autoHideRunnable)
                    topBar.visibility = View.GONE
                }
            })
            var downX = 0f
            var downY = 0f
            var downAt = 0L
            var gestureMode = ""
            var startBrightness = 0.6f
            var startVolume = 0
            var maxVolume = 15
            var startPosMsGesture = 0L
            var durationMsGesture = 0L
            var lastSeekTargetMs = 0L
            val audioMgr = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            setOnTouchListener { v, ev ->
                if (isTvDevice) return@setOnTouchListener false
                when (ev.actionMasked) {
                    android.view.MotionEvent.ACTION_DOWN -> {
                        downX = ev.x
                        downY = ev.y
                        downAt = System.currentTimeMillis()
                        gestureMode = ""
                        val curAttr = window.attributes.screenBrightness
                        startBrightness = if (curAttr in 0.0f..1.0f) {
                            curAttr
                        } else {
                            try {
                                (Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS) / 255f)
                                    .coerceIn(0.05f, 1.0f)
                            } catch (_: Throwable) {
                                0.6f
                            }
                        }
                        maxVolume = (audioMgr?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 15).coerceAtLeast(1)
                        startVolume = audioMgr?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: (maxVolume / 2)
                        startPosMsGesture = (player?.currentPosition ?: 0L).coerceAtLeast(0L)
                        durationMsGesture = (player?.duration ?: 0L).coerceAtLeast(0L)
                        lastSeekTargetMs = startPosMsGesture
                    }
                    android.view.MotionEvent.ACTION_MOVE -> {
                        val dx = ev.x - downX
                        val dy = ev.y - downY
                        if (gestureMode.isEmpty()) {
                            val dist = kotlin.math.hypot(dx.toDouble(), dy.toDouble())
                            if (dist < dp(14).toDouble()) return@setOnTouchListener false
                            gestureMode = if (kotlin.math.abs(dx) >= kotlin.math.abs(dy) && durationMsGesture > 0L) {
                                "seek"
                            } else if (kotlin.math.abs(dy) > kotlin.math.abs(dx)) {
                                if (downX < (v.width / 2f)) "brightness" else "volume"
                            } else {
                                return@setOnTouchListener false
                            }
                        }
                        when (gestureMode) {
                            "brightness" -> {
                                val range = (v.height * 0.65f).coerceAtLeast(dp(180).toFloat())
                                val next = (startBrightness - dy / range).coerceIn(0.05f, 1.0f)
                                window.attributes = window.attributes.apply {
                                    screenBrightness = next
                                }
                                showGestureHud("亮度 ${(next * 100f).toInt()}%")
                                return@setOnTouchListener true
                            }
                            "volume" -> {
                                val range = (v.height * 0.65f).coerceAtLeast(dp(180).toFloat())
                                val ratio = (startVolume.toFloat() / maxVolume.toFloat() - dy / range).coerceIn(0f, 1f)
                                val nextVol = kotlin.math.round(ratio * maxVolume).toInt().coerceIn(0, maxVolume)
                                try {
                                    audioMgr?.setStreamVolume(AudioManager.STREAM_MUSIC, nextVol, 0)
                                } catch (_: Throwable) {
                                }
                                showGestureHud("音量 ${(nextVol * 100f / maxVolume).toInt()}%")
                                return@setOnTouchListener true
                            }
                            "seek" -> {
                                val spanMs = (durationMsGesture * 0.55f).toLong().coerceIn(45_000L, 180_000L)
                                val widthPx = v.width.toFloat().coerceAtLeast(dp(240).toFloat())
                                val deltaMs = ((dx / widthPx) * spanMs.toFloat()).toLong()
                                val targetMs = (startPosMsGesture + deltaMs).coerceIn(0L, durationMsGesture)
                                lastSeekTargetMs = targetMs
                                val deltaSec = ((targetMs - startPosMsGesture) / 1000L).toInt()
                                val sign = if (deltaSec >= 0) "+" else ""
                                showGestureHud("${formatGestureTime(targetMs)} / ${formatGestureTime(durationMsGesture)} (${sign}${deltaSec}s)")
                                return@setOnTouchListener true
                            }
                        }
                    }
                    android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> {
                        if (gestureMode == "seek") {
                            player?.seekTo(lastSeekTargetMs)
                            scheduleHideGestureHud()
                            gestureMode = ""
                            return@setOnTouchListener true
                        }
                        if (gestureMode.isNotEmpty()) {
                            scheduleHideGestureHud()
                            gestureMode = ""
                            return@setOnTouchListener true
                        }
                        if (ev.actionMasked == android.view.MotionEvent.ACTION_UP) {
                            val moved = kotlin.math.hypot((ev.x - downX).toDouble(), (ev.y - downY).toDouble())
                            val dt = System.currentTimeMillis() - downAt
                            if (moved < dp(18).toDouble() && dt < 400L) {
                                toggleControls()
                                return@setOnTouchListener true
                            }
                        }
                    }
                }
                false
            }
        }
        root.addView(
            playerView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        loadingView = ProgressBar(this).apply {
            visibility = View.VISIBLE
        }
        root.addView(
            loadingView,
            FrameLayout.LayoutParams(dp(44), dp(44), Gravity.CENTER)
        )

        gestureHud = TextView(this).apply {
            visibility = View.GONE
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setPadding(dp(16), dp(8), dp(16), dp(8))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(999).toFloat()
                setColor(Color.argb(205, 18, 18, 22))
                setStroke(dp(1), Color.argb(55, 255, 255, 255))
            }
        }
        root.addView(
            gestureHud,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        )

        topBar = buildTopBar(title, subtitle, hasPrev, hasNext).apply {
            visibility = View.GONE
        }
        root.addView(
            topBar,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP
            )
        )

        setContentView(root)
        root.post { hideSystemBars() }
        if (hideControlsInitially) {
            hideAllControls()
        }
        initPlayer(currentUrl, startPosMs)
    }

    private fun showGestureHud(text: String) {
        if (!::gestureHud.isInitialized) return
        mainHandler.removeCallbacks(hideGestureHudRunnable)
        gestureHud.text = text
        gestureHud.visibility = View.VISIBLE
    }

    private fun scheduleHideGestureHud() {
        mainHandler.removeCallbacks(hideGestureHudRunnable)
        mainHandler.postDelayed(hideGestureHudRunnable, 450L)
    }

    private fun formatGestureTime(ms: Long): String {
        val totalSec = (ms / 1000L).coerceAtLeast(0L)
        val m = totalSec / 60L
        val s = totalSec % 60L
        return String.format("%02d:%02d", m, s)
    }

    @OptIn(UnstableApi::class)
    private fun hideAllControls() {
        mainHandler.removeCallbacks(autoHideRunnable)
        playerView.hideController()
        topBar.visibility = View.GONE
    }

    @OptIn(UnstableApi::class)
    private fun showControlsTemporarily() {
        mainHandler.removeCallbacks(autoHideRunnable)
        playerView.showController()
        topBar.visibility = View.VISIBLE
        mainHandler.postDelayed(autoHideRunnable, 3000L)
    }

    @OptIn(UnstableApi::class)
    private fun toggleControls() {
        if (playerView.isControllerFullyVisible || topBar.visibility == View.VISIBLE) {
            hideAllControls()
        } else {
            showControlsTemporarily()
        }
    }

    private fun buildTopBar(
        title: String,
        subtitle: String,
        hasPrev: Boolean,
        hasNext: Boolean
    ): LinearLayout {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(34), dp(12), dp(10))
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Color.argb(205, 0, 0, 0), Color.TRANSPARENT)
            )
        }

        val backBtn = makePillButton("‹ 返回").apply {
            setOnClickListener { finishWithAction("close") }
        }
        bar.addView(backBtn)

        val titleBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), 0, dp(8), 0)
        }
        val titleView = TextView(this).apply {
            text = if (subtitle.isNotBlank()) "$title · $subtitle" else title
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        val badgeView = TextView(this).apply {
            text = if (isTvDevice) {
                "原生硬解 · 确定暂停 · ←→快进退 · ↑↓上下集 · 菜单调速"
            } else {
                "原生硬解 · ExoPlayer"
            }
            setTextColor(Color.argb(200, 110, 231, 183))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
        }
        titleBox.addView(titleView)
        titleBox.addView(badgeView)
        bar.addView(
            titleBox,
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )

        if (hasPrev) {
            bar.addView(makePillButton("上集").apply {
                setOnClickListener { finishWithAction("prev") }
            }, spacedParams())
        }
        if (hasNext) {
            bar.addView(makePillButton("下集").apply {
                setOnClickListener { finishWithAction("next") }
            }, spacedParams())
        }

        speedBtn = makePillButton(formatSpeed(currentSpeed)).apply {
            setOnClickListener { cycleSpeed() }
        }
        bar.addView(speedBtn, spacedParams())

        fitBtn = makePillButton(if (fitMode == "cover") "铺满" else "适应").apply {
            setOnClickListener { toggleFitMode() }
        }
        bar.addView(fitBtn, spacedParams())

        if (!isTvDevice) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
            ) {
                val pipBtn = makePillButton("小窗").apply {
                    setOnClickListener { enterPipIfSupported() }
                }
                bar.addView(pipBtn, spacedParams())
            }
            val rotateBtn = makePillButton(if (isLandscape) "竖屏" else "横屏").apply {
                setOnClickListener {
                    isLandscape = !isLandscape
                    requestedOrientation = if (isLandscape) {
                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    } else {
                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    }
                    text = if (isLandscape) "竖屏" else "横屏"
                }
            }
            bar.addView(rotateBtn, spacedParams())
        }

        return bar
    }

    private fun makePillButton(label: String): TextView {
        val bg = GradientDrawable().apply {
            cornerRadius = dp(8).toFloat()
            setColor(Color.argb(120, 255, 255, 255))
        }
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            setPadding(dp(9), dp(6), dp(9), dp(6))
            background = bg
            gravity = Gravity.CENTER
        }
    }

    private fun spacedParams(): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply {
            marginStart = dp(6)
        }
    }

    private fun formatSpeed(v: Float): String {
        return if (v % 1f == 0f) "${v.toInt()}x" else "${v}x"
    }

    private fun cycleSpeed() {
        val idx = speeds.indexOfFirst { kotlin.math.abs(it - currentSpeed) < 0.05f }
        currentSpeed = speeds[(idx + 1) % speeds.size]
        player?.setPlaybackSpeed(currentSpeed)
        speedBtn.text = formatSpeed(currentSpeed)
        Toast.makeText(this, "播放速度 ${formatSpeed(currentSpeed)}", Toast.LENGTH_SHORT).show()
    }

    @OptIn(UnstableApi::class)
    private fun toggleFitMode() {
        fitMode = if (fitMode == "cover") "contain" else "cover"
        playerView.resizeMode = if (fitMode == "cover") {
            AspectRatioFrameLayout.RESIZE_MODE_ZOOM
        } else {
            AspectRatioFrameLayout.RESIZE_MODE_FIT
        }
        fitBtn.text = if (fitMode == "cover") "铺满" else "适应"
    }

    @OptIn(UnstableApi::class)
    private fun initPlayer(url: String, startPosMs: Long) {
        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()

        val httpFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(15_000)
            .setUserAgent("HongguoAndroidExoPlayer/1.0")

        val mediaSourceFactory = DefaultMediaSourceFactory(httpFactory)

        val renderersFactory = DefaultRenderersFactory(this).apply {
            setEnableDecoderFallback(true)
        }

        val exo = ExoPlayer.Builder(this, renderersFactory)
            .setMediaSourceFactory(mediaSourceFactory)
            .setAudioAttributes(audioAttrs, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        exo.volume = 1.0f

        exo.addListener(object : Player.Listener {
            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width > 0 && videoSize.height > 0) {
                    videoWidth = videoSize.width
                    videoHeight = videoSize.height
                }
            }

            override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) {
                if (playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE) {
                    exo.volume = 1.0f
                    if (exo.playWhenReady && exo.playbackState == Player.STATE_READY && !exo.isPlaying) {
                        exo.play()
                    }
                }
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying && exo.volume < 0.99f) {
                    exo.volume = 1.0f
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                when (playbackState) {
                    Player.STATE_BUFFERING -> loadingView.visibility = View.VISIBLE
                    Player.STATE_READY -> {
                        loadingView.visibility = View.GONE
                        mainHandler.removeCallbacks(resetAudioRecoveryRunnable)
                        mainHandler.postDelayed(resetAudioRecoveryRunnable, 5000L)
                        if (hideControlsInitially && !initialHideDone) {
                            initialHideDone = true
                            hideAllControls()
                        }
                    }
                    Player.STATE_ENDED -> finishWithAction("ended")
                    Player.STATE_IDLE -> Unit
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                val isRecoverableAudioOrDecoderError =
                    error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED ||
                        error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED ||
                        error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
                if (isRecoverableAudioOrDecoderError && audioRecoveryCount < 2 && !resultSent && !isFinishing) {
                    audioRecoveryCount += 1
                    val resumePos = (player?.currentPosition ?: 0L).coerceAtLeast(0L)
                    mainHandler.removeCallbacks(resetAudioRecoveryRunnable)
                    audioRecoverRunnable?.let { mainHandler.removeCallbacks(it) }
                    try {
                        playerView.player = null
                        player?.playWhenReady = false
                        player?.volume = 0f
                        player?.stop()
                        player?.clearMediaItems()
                        player?.release()
                    } catch (_: Throwable) {
                    } finally {
                        player = null
                    }
                    Toast.makeText(this@NativePlayerActivity, "音频通道已自动恢复", Toast.LENGTH_SHORT).show()
                    val recoverTask = Runnable {
                        if (!resultSent && !isFinishing && !isDestroyed) {
                            initPlayer(currentUrl, resumePos)
                        }
                    }
                    audioRecoverRunnable = recoverTask
                    mainHandler.postDelayed(recoverTask, 220L)
                    return
                }
                loadingView.visibility = View.GONE
                val parsed = Uri.parse(currentUrl)
                val safeSrc = "${parsed.scheme ?: "?"}://${parsed.authority ?: "?"}${parsed.path ?: ""}"
                val causeName = error.cause?.javaClass?.simpleName ?: ""
                val causeMsg = error.cause?.message ?: error.message ?: "unknown"
                val detail = "[${error.errorCodeName}] $causeName: $causeMsg ($safeSrc)"
                Toast.makeText(this@NativePlayerActivity, detail, Toast.LENGTH_LONG).show()
                finishWithAction("error", detail)
            }
        })

        player = exo
        playerView.player = exo

        val mediaItem = MediaItem.fromUri(Uri.parse(url))
        exo.setMediaItem(mediaItem)
        exo.setPlaybackSpeed(currentSpeed)
        if (startPosMs > 1000L) {
            exo.seekTo(startPosMs)
        }
        exo.prepare()
        exo.playWhenReady = true
    }

    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_FULLSCREEN
        )
    }

    private fun enterPipIfSupported(): Boolean {
        if (isTvDevice) return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        if (!packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false
        val exo = player ?: return false
        if (!exo.isPlaying && exo.playbackState == Player.STATE_ENDED) return false
        return try {
            val rawRatio = if (videoWidth > 0 && videoHeight > 0) {
                videoWidth.toFloat() / videoHeight.toFloat()
            } else {
                16f / 9f
            }
            // Android PiP 允许的宽高比区间为 [1/2.39, 2.39]
            val clamped = rawRatio.coerceIn(0.45f, 2.35f)
            val num = (clamped * 1000).toInt().coerceAtLeast(1)
            val builder = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(num, 1000))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                builder.setAutoEnterEnabled(true)
            }
            enterPictureInPictureMode(builder.build())
        } catch (_: Throwable) {
            false
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && !(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode)) {
            hideSystemBars()
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        // 平板/手机返回桌面或切换其他 App 时自动进入画中画小窗，互不干扰
        if (!isTvDevice && player?.isPlaying == true) {
            enterPipIfSupported()
        }
    }

    @OptIn(UnstableApi::class)
    override fun onPictureInPictureModeChanged(
        isInPictureInPictureMode: Boolean,
        newConfig: Configuration
    ) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        if (isInPictureInPictureMode) {
            topBar.visibility = View.GONE
            playerView.useController = false
        } else {
            playerView.useController = true
            topBar.visibility = View.VISIBLE
            hideSystemBars()
            if (lifecycle.currentState == Lifecycle.State.CREATED) {
                // 用户直接关闭了画中画悬浮窗，释放播放资源
                finishWithAction("close")
            }
        }
    }

    private fun finishWithAction(action: String, errorMsg: String = "") {
        if (resultSent) return
        resultSent = true
        mainHandler.removeCallbacks(autoHideRunnable)
        mainHandler.removeCallbacks(hideGestureHudRunnable)
        mainHandler.removeCallbacks(resetAudioRecoveryRunnable)
        audioRecoverRunnable?.let { mainHandler.removeCallbacks(it) }
        audioRecoverRunnable = null
        val posMs = player?.currentPosition ?: 0L
        val durMs = (player?.duration ?: 0L).coerceAtLeast(0L)
        // 立即停止并释放播放器与底层流连接，避免返回列表后占用解码器或本地代理连接
        try {
            playerView.player = null
            player?.playWhenReady = false
            player?.volume = 0f
            player?.stop()
            player?.clearMediaItems()
            player?.release()
        } catch (_: Throwable) {
        } finally {
            player = null
        }
        val data = Intent().apply {
            putExtra(EXTRA_ACTION, action)
            putExtra(EXTRA_POSITION_MS, posMs)
            putExtra(EXTRA_DURATION_MS, durMs)
            putExtra(EXTRA_SPEED, currentSpeed)
            putExtra(EXTRA_FIT_MODE, fitMode)
            putExtra(EXTRA_LANDSCAPE, isLandscape)
            putExtra(EXTRA_ERROR, errorMsg)
        }
        setResult(Activity.RESULT_OK, data)
        finish()
    }

    @OptIn(UnstableApi::class)
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_CENTER,
                KeyEvent.KEYCODE_ENTER,
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                    val exo = player ?: return super.dispatchKeyEvent(event)
                    if (exo.isPlaying) {
                        exo.pause()
                        Toast.makeText(this, "已暂停", Toast.LENGTH_SHORT).show()
                    } else {
                        exo.play()
                        Toast.makeText(this, "继续播放", Toast.LENGTH_SHORT).show()
                    }
                    showControlsTemporarily()
                    return true
                }
                KeyEvent.KEYCODE_DPAD_LEFT,
                KeyEvent.KEYCODE_MEDIA_REWIND -> {
                    val exo = player ?: return super.dispatchKeyEvent(event)
                    val target = (exo.currentPosition - 10_000L).coerceAtLeast(0L)
                    exo.seekTo(target)
                    showControlsTemporarily()
                    Toast.makeText(this, "快退 10 秒", Toast.LENGTH_SHORT).show()
                    return true
                }
                KeyEvent.KEYCODE_DPAD_RIGHT,
                KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                    val exo = player ?: return super.dispatchKeyEvent(event)
                    val dur = exo.duration
                    val rawTarget = exo.currentPosition + 10_000L
                    val target = if (dur > 0L) rawTarget.coerceAtMost(dur) else rawTarget
                    exo.seekTo(target)
                    showControlsTemporarily()
                    Toast.makeText(this, "快进 10 秒", Toast.LENGTH_SHORT).show()
                    return true
                }
                KeyEvent.KEYCODE_DPAD_UP,
                KeyEvent.KEYCODE_CHANNEL_UP,
                KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                    if (hasPrev) {
                        finishWithAction("prev")
                    } else {
                        Toast.makeText(this, "已经是第 1 集", Toast.LENGTH_SHORT).show()
                    }
                    return true
                }
                KeyEvent.KEYCODE_DPAD_DOWN,
                KeyEvent.KEYCODE_CHANNEL_DOWN,
                KeyEvent.KEYCODE_MEDIA_NEXT -> {
                    if (hasNext) {
                        finishWithAction("next")
                    } else {
                        Toast.makeText(this, "已经是最后一集", Toast.LENGTH_SHORT).show()
                    }
                    return true
                }
                KeyEvent.KEYCODE_MENU,
                KeyEvent.KEYCODE_INFO,
                KeyEvent.KEYCODE_PROG_YELLOW -> {
                    cycleSpeed()
                    showControlsTemporarily()
                    return true
                }
                KeyEvent.KEYCODE_0,
                KeyEvent.KEYCODE_PROG_BLUE -> {
                    toggleFitMode()
                    showControlsTemporarily()
                    Toast.makeText(this, if (fitMode == "cover") "画面：铺满" else "画面：适应", Toast.LENGTH_SHORT).show()
                    return true
                }
                KeyEvent.KEYCODE_BACK,
                KeyEvent.KEYCODE_ESCAPE -> {
                    if (event.repeatCount == 0) {
                        finishWithAction("close")
                    }
                    return true
                }
            }
        } else if (event.action == KeyEvent.ACTION_UP) {
            if (resultSent && (event.keyCode == KeyEvent.KEYCODE_BACK || event.keyCode == KeyEvent.KEYCODE_ESCAPE)) {
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        finishWithAction("close")
    }

    override fun onResume() {
        super.onResume()
        player?.volume = 1.0f
        if (!(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode)) {
            hideSystemBars()
        }
    }

    override fun onPause() {
        super.onPause()
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode
        // 画中画、分屏多窗口或熄屏锁屏状态下保持继续播放，互不干扰
        val inMultiWindow = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInMultiWindowMode
        val isScreenOn = try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                pm?.isInteractive ?: true
            } else {
                @Suppress("DEPRECATION")
                pm?.isScreenOn ?: true
            }
        } catch (_: Throwable) {
            true
        }
        if (isScreenOn && !inPip && !inMultiWindow) {
            player?.pause()
        }
    }

    override fun onStop() {
        super.onStop()
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode
        if (!inPip && isFinishing) {
            player?.pause()
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(autoHideRunnable)
        mainHandler.removeCallbacks(hideGestureHudRunnable)
        mainHandler.removeCallbacks(resetAudioRecoveryRunnable)
        audioRecoverRunnable?.let { mainHandler.removeCallbacks(it) }
        audioRecoverRunnable = null
        super.onDestroy()
        try {
            playerView.player = null
            player?.playWhenReady = false
            player?.volume = 0f
            player?.stop()
            player?.release()
        } catch (_: Throwable) {
        } finally {
            player = null
        }
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    companion object {
        const val EXTRA_URL = "url"
        const val EXTRA_TITLE = "title"
        const val EXTRA_SUBTITLE = "subtitle"
        const val EXTRA_START_POS_MS = "start_pos_ms"
        const val EXTRA_SPEED = "speed"
        const val EXTRA_FIT_MODE = "fit_mode"
        const val EXTRA_HAS_PREV = "has_prev"
        const val EXTRA_HAS_NEXT = "has_next"
        const val EXTRA_IS_TV = "is_tv"
        const val EXTRA_HIDE_CONTROLS = "hide_controls"
        const val EXTRA_LANDSCAPE = "landscape"

        const val EXTRA_ACTION = "result_action"
        const val EXTRA_POSITION_MS = "result_position_ms"
        const val EXTRA_DURATION_MS = "result_duration_ms"
        const val EXTRA_ERROR = "result_error"
    }
}
"""

DLNA_CAST_SERVICE_TEMPLATE = """package __PACKAGE__

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

class DlnaCastService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            releaseWakeLock()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
            stopSelf()
            return START_NOT_STICKY
        }

        val title = intent?.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "红果极速版" }
        val deviceName = intent?.getStringExtra(EXTRA_DEVICE_NAME).orEmpty().ifBlank { "DLNA 电视" }

        ensureNotificationChannel()
        val notification = buildNotification(title, deviceName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        acquireWakeLock()
        return START_STICKY
    }

    override fun onDestroy() {
        releaseWakeLock()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hongguo:dlna_cast").apply {
                setReferenceCounted(false)
                acquire(4 * 60 * 60 * 1000L)
            }
        } catch (_: Throwable) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Throwable) {
        } finally {
            wakeLock = null
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "DLNA 投屏保活",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "投屏期间保持局域网解密代理在后台运行，返回桌面互不干扰"
            setSound(null, null)
            enableVibration(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(title: String, deviceName: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val openPending = PendingIntent.getActivity(this, 0, openIntent, piFlags)

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle("正在投屏至 $deviceName")
            .setContentText("$title · 返回桌面打开其他 App 互不干扰")
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openPending)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        const val ACTION_STOP = "com.hongguo.dlna.STOP"
        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_DEVICE_NAME = "extra_device_name"
        private const val CHANNEL_ID = "hongguo_dlna_cast"
        private const val NOTIFICATION_ID = 42088
    }
}
"""

MAIN_ACTIVITY_TEMPLATE = """package __PACKAGE__

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import org.json.JSONObject

class MainActivity : TauriActivity() {

    @Volatile
    private var attachedWebView: WebView? = null
    @Volatile
    private var lastResultJson: String = ""
    private var multicastLock: WifiManager.MulticastLock? = null
    private var webAudioFocusRequest: AudioFocusRequest? = null
    @Volatile
    private var immersiveFullscreen: Boolean = false
    @Volatile
    private var keepScreenOn: Boolean = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (isAndroidTv()) {
            setImmersiveFullscreen(true)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && (immersiveFullscreen || isAndroidTv())) {
            applyImmersiveSystemBars(true)
        }
    }

    fun setImmersiveFullscreen(enabled: Boolean) {
        immersiveFullscreen = enabled
        runOnUiThread {
            applyImmersiveSystemBars(enabled)
        }
    }

    fun setScreenBrightness(level: Float) {
        runOnUiThread {
            try {
                window.attributes = window.attributes.apply {
                    screenBrightness = if (level < 0f) {
                        WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                    } else {
                        level.coerceIn(0.05f, 1.0f)
                    }
                }
            } catch (_: Throwable) {
            }
        }
    }

    fun setKeepScreenOn(enabled: Boolean) {
        keepScreenOn = enabled
        runOnUiThread {
            try {
                if (enabled || immersiveFullscreen) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            } catch (_: Throwable) {
            }
        }
    }

    fun getMediaVolume(): Float {
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return -1f
            val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC).coerceIn(0, maxVol)
            curVol.toFloat() / maxVol.toFloat()
        } catch (_: Throwable) {
            -1f
        }
    }

    fun setMediaVolume(level: Float) {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val nextVol = kotlin.math.round(level.coerceIn(0f, 1f) * maxVol).toInt().coerceIn(0, maxVol)
            am.setStreamVolume(AudioManager.STREAM_MUSIC, nextVol, 0)
        } catch (_: Throwable) {
        }
    }

    fun requestAudioFocus(): Boolean {
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = webAudioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                            .build()
                    )
                    .setOnAudioFocusChangeListener { }
                    .build()
                    .also { webAudioFocusRequest = it }
                am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN) ==
                    AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun abandonWebAudioFocus() {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                webAudioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(null)
            }
        } catch (_: Throwable) {
        }
    }

    fun setScreenOrientation(mode: String) {
        runOnUiThread {
            try {
                requestedOrientation = when (mode.lowercase()) {
                    "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            } catch (_: Throwable) {
            }
        }
    }

    fun installApk(apkPath: String): String {
        return try {
            val src = File(apkPath)
            if (!src.exists() || src.length() < 1024L) {
                return "error:安装包文件不存在或已损坏"
            }
            val updatesDir = File(cacheDir, "updates")
            if (!updatesDir.exists()) updatesDir.mkdirs()
            val target = File(updatesDir, "hongguo-update.apk")
            if (src.absolutePath != target.absolutePath) {
                src.copyTo(target, overwrite = true)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                runOnUiThread {
                    Toast.makeText(this, "请允许安装未知应用，授权后返回再点安装", Toast.LENGTH_LONG).show()
                }
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:$packageName")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(permIntent)
                return "permission_required"
            }
            val uri = FileProvider.getUriForFile(this, "$packageName.updateprovider", target)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(installIntent)
            "ok"
        } catch (e: Throwable) {
            "error:${e.message ?: "无法调起系统安装器"}"
        }
    }

    fun getScreenBrightness(): Float {
        return try {
            val cur = window.attributes.screenBrightness
            if (cur in 0.0f..1.0f) {
                cur
            } else {
                val sys = android.provider.Settings.System.getInt(
                    contentResolver,
                    android.provider.Settings.System.SCREEN_BRIGHTNESS
                )
                (sys / 255f).coerceIn(0.05f, 1.0f)
            }
        } catch (_: Throwable) {
            0.6f
        }
    }

    private fun applyImmersiveSystemBars(enabled: Boolean) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                window.attributes = window.attributes.apply {
                    layoutInDisplayCutoutMode = if (enabled) {
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    } else {
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
                    }
                }
            }
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                WindowCompat.setDecorFitsSystemWindows(window, false)
                val controller = WindowInsetsControllerCompat(window, window.decorView)
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = (
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        or View.SYSTEM_UI_FLAG_FULLSCREEN
                )
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
                if (!keepScreenOn) {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                WindowCompat.setDecorFitsSystemWindows(window, true)
                val controller = WindowInsetsControllerCompat(window, window.decorView)
                controller.show(WindowInsetsCompat.Type.systemBars())
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
            }
        } catch (_: Throwable) {
        }
    }

    override fun onDestroy() {
        abandonWebAudioFocus()
        releaseMulticastLock()
        super.onDestroy()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        attachedWebView = webView
        // 锁定 WebView 缩放与系统字体倍率，防止手机与 TV 上页面整体被放大
        try {
            webView.settings.apply {
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                useWideViewPort = true
                loadWithOverviewMode = true
                textZoom = 100
                domStorageEnabled = true
                javaScriptEnabled = true
                mediaPlaybackRequiresUserGesture = false
            }
        } catch (_: Throwable) {
        }
        webView.addJavascriptInterface(NativePlayerBridge(this), "HongguoNativePlayer")
    }

    override fun onPause() {
        super.onPause()
        // 熄屏时保持 WebView 播放定时器活跃，避免页内 <video> 自动停止播放
        if (!isFinishing && immersiveFullscreen) {
            val isScreenOn = try {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                    pm?.isInteractive ?: true
                } else {
                    @Suppress("DEPRECATION")
                    pm?.isScreenOn ?: true
                }
            } catch (_: Throwable) {
                true
            }
            if (!isScreenOn) {
                try {
                    attachedWebView?.onResume()
                    attachedWebView?.resumeTimers()
                } catch (_: Throwable) {
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (immersiveFullscreen || isAndroidTv()) {
            applyImmersiveSystemBars(true)
        } else if (keepScreenOn) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        // 从原生全屏播放器返回后，强制恢复 WebView 渲染、定时器与视口布局
        attachedWebView?.post {
            try {
                if (!isFinishing && !isDestroyed) {
                    attachedWebView?.onResume()
                    attachedWebView?.resumeTimers()
                    attachedWebView?.requestLayout()
                }
            } catch (_: Throwable) {
            }
        }
    }

    fun launchNativePlayer(
        url: String,
        title: String,
        subtitle: String,
        startPosMs: Long,
        speed: Float,
        fitMode: String,
        hasPrev: Boolean,
        hasNext: Boolean,
        hideControls: Boolean = true,
        landscape: Boolean = false
    ) {
        abandonWebAudioFocus()
        runOnUiThread {
            val intent = Intent(this, NativePlayerActivity::class.java).apply {
                putExtra(NativePlayerActivity.EXTRA_URL, url)
                putExtra(NativePlayerActivity.EXTRA_TITLE, title)
                putExtra(NativePlayerActivity.EXTRA_SUBTITLE, subtitle)
                putExtra(NativePlayerActivity.EXTRA_START_POS_MS, startPosMs)
                putExtra(NativePlayerActivity.EXTRA_SPEED, speed)
                putExtra(NativePlayerActivity.EXTRA_FIT_MODE, fitMode)
                putExtra(NativePlayerActivity.EXTRA_HAS_PREV, hasPrev)
                putExtra(NativePlayerActivity.EXTRA_HAS_NEXT, hasNext)
                putExtra(NativePlayerActivity.EXTRA_IS_TV, isAndroidTv())
                putExtra(NativePlayerActivity.EXTRA_HIDE_CONTROLS, hideControls)
                putExtra(NativePlayerActivity.EXTRA_LANDSCAPE, landscape)
            }
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQ_NATIVE_PLAYER)
        }
    }

    fun isAndroidTv(): Boolean {
        val uiMode = getSystemService(android.content.Context.UI_MODE_SERVICE) as? android.app.UiModeManager
        val isTvMode = uiMode?.currentModeType == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION
        val hasLeanback = packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
        return isTvMode || hasLeanback
    }

    fun acquireMulticastLock() {
        try {
            if (multicastLock?.isHeld == true) return
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
            multicastLock = wm.createMulticastLock("hongguo_dlna_ssdp").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {
        }
    }

    fun releaseMulticastLock() {
        try {
            if (multicastLock?.isHeld == true) {
                multicastLock?.release()
            }
        } catch (_: Throwable) {
        } finally {
            multicastLock = null
        }
    }

    fun startCastKeepAlive(title: String, deviceName: String) {
        runOnUiThread {
            try {
                val intent = Intent(this, DlnaCastService::class.java).apply {
                    putExtra(DlnaCastService.EXTRA_TITLE, title)
                    putExtra(DlnaCastService.EXTRA_DEVICE_NAME, deviceName)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(intent)
                } else {
                    startService(intent)
                }
            } catch (_: Throwable) {
            }
        }
    }

    fun stopCastKeepAlive() {
        runOnUiThread {
            try {
                val intent = Intent(this, DlnaCastService::class.java).apply {
                    action = DlnaCastService.ACTION_STOP
                }
                startService(intent)
            } catch (_: Throwable) {
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_NATIVE_PLAYER) return

        val action = data?.getStringExtra(NativePlayerActivity.EXTRA_ACTION) ?: "close"
        val posMs = data?.getLongExtra(NativePlayerActivity.EXTRA_POSITION_MS, 0L) ?: 0L
        val durMs = data?.getLongExtra(NativePlayerActivity.EXTRA_DURATION_MS, 0L) ?: 0L
        val speed = data?.getFloatExtra(NativePlayerActivity.EXTRA_SPEED, 1.0f) ?: 1.0f
        val fitMode = data?.getStringExtra(NativePlayerActivity.EXTRA_FIT_MODE) ?: "contain"
        val landscape = data?.getBooleanExtra(NativePlayerActivity.EXTRA_LANDSCAPE, false) ?: false
        val err = data?.getStringExtra(NativePlayerActivity.EXTRA_ERROR) ?: ""

        // 连播切集间隙临时保持方向一致，防止系统竖屏锁导致闪回竖屏
        if (action in listOf("ended", "next", "prev") && landscape) {
            setScreenOrientation("landscape")
        } else if (action == "close" || action == "error") {
            setScreenOrientation("auto")
        }

        val payload = JSONObject().apply {
            put("action", action)
            put("positionSec", posMs / 1000.0)
            put("durationSec", durMs / 1000.0)
            put("speed", speed.toDouble())
            put("fitMode", fitMode)
            put("landscape", landscape)
            put("error", err)
        }.toString()

        lastResultJson = payload
        attachedWebView?.post {
            try {
                if (!isFinishing && !isDestroyed) {
                    val js = "window.__HONGGUO_NATIVE_PLAYER_EVENT__ && window.__HONGGUO_NATIVE_PLAYER_EVENT__($payload);"
                    attachedWebView?.evaluateJavascript(js, null)
                }
            } catch (_: Throwable) {
            }
        }
    }

    private class NativePlayerBridge(private val activity: MainActivity) {
        @JavascriptInterface
        fun isAvailable(): Boolean = true

        @JavascriptInterface
        fun isAndroidTv(): Boolean = activity.isAndroidTv()

        @JavascriptInterface
        fun play(
            url: String,
            title: String,
            subtitle: String,
            startPosMs: Long,
            speed: Float,
            fitMode: String,
            hasPrev: Boolean,
            hasNext: Boolean,
            hideControls: Boolean,
            landscape: Boolean
        ) {
            activity.launchNativePlayer(url, title, subtitle, startPosMs, speed, fitMode, hasPrev, hasNext, hideControls, landscape)
        }

        @JavascriptInterface
        fun play(
            url: String,
            title: String,
            subtitle: String,
            startPosMs: Long,
            speed: Float,
            fitMode: String,
            hasPrev: Boolean,
            hasNext: Boolean,
            hideControls: Boolean
        ) {
            activity.launchNativePlayer(url, title, subtitle, startPosMs, speed, fitMode, hasPrev, hasNext, hideControls, false)
        }

        @JavascriptInterface
        fun play(
            url: String,
            title: String,
            subtitle: String,
            startPosMs: Long,
            speed: Float,
            fitMode: String,
            hasPrev: Boolean,
            hasNext: Boolean
        ) {
            activity.launchNativePlayer(url, title, subtitle, startPosMs, speed, fitMode, hasPrev, hasNext, true, false)
        }

        @JavascriptInterface
        fun getLastResult(): String = activity.lastResultJson

        @JavascriptInterface
        fun acquireMulticastLock() {
            activity.acquireMulticastLock()
        }

        @JavascriptInterface
        fun releaseMulticastLock() {
            activity.releaseMulticastLock()
        }

        @JavascriptInterface
        fun startCastKeepAlive(title: String, deviceName: String) {
            activity.startCastKeepAlive(title, deviceName)
        }

        @JavascriptInterface
        fun stopCastKeepAlive() {
            activity.stopCastKeepAlive()
        }

        @JavascriptInterface
        fun setImmersiveFullscreen(enabled: Boolean) {
            activity.setImmersiveFullscreen(enabled)
        }

        @JavascriptInterface
        fun setScreenBrightness(level: Float) {
            activity.setScreenBrightness(level)
        }

        @JavascriptInterface
        fun getScreenBrightness(): Float = activity.getScreenBrightness()

        @JavascriptInterface
        fun getMediaVolume(): Float = activity.getMediaVolume()

        @JavascriptInterface
        fun setMediaVolume(level: Float) {
            activity.setMediaVolume(level)
        }

        @JavascriptInterface
        fun requestAudioFocus(): Boolean = activity.requestAudioFocus()

        @JavascriptInterface
        fun setKeepScreenOn(enabled: Boolean) {
            activity.setKeepScreenOn(enabled)
        }

        @JavascriptInterface
        fun setScreenOrientation(mode: String) {
            activity.setScreenOrientation(mode)
        }

        @JavascriptInterface
        fun installApk(apkPath: String): String = activity.installApk(apkPath)
    }

    companion object {
        private const val REQ_NATIVE_PLAYER = 42001
    }
}
"""


def find_main_activity() -> tuple[pathlib.Path, str]:
    candidates = list(JAVA_ROOT.rglob("MainActivity.kt"))
    if not candidates:
        raise FileNotFoundError(f"未找到 MainActivity.kt（搜索目录：{JAVA_ROOT}）")
    path = candidates[0]
    text = path.read_text(encoding="utf-8")
    m = re.search(r"^\s*package\s+([A-Za-z0-9_.]+)", text, re.MULTILINE)
    if not m:
        raise ValueError(f"无法从 {path} 解析 package 名称")
    return path, m.group(1)


NETWORK_SECURITY_CONFIG_XML = """<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true" />
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="true">127.0.0.1</domain>
        <domain includeSubdomains="true">localhost</domain>
    </domain-config>
</network-security-config>
"""


UPDATE_FILE_PATHS_XML = """<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="update_cache" path="updates/" />
    <files-path name="update_files" path="." />
</paths>
"""


def write_network_security_config() -> None:
    xml_dir = APP_DIR / "src" / "main" / "res" / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = xml_dir / "network_security_config.xml"
    cfg_path.write_text(NETWORK_SECURITY_CONFIG_XML, encoding="utf-8")
    print(f"已写入 {cfg_path}")


def write_update_file_paths() -> None:
    xml_dir = APP_DIR / "src" / "main" / "res" / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = xml_dir / "update_file_paths.xml"
    cfg_path.write_text(UPDATE_FILE_PATHS_XML, encoding="utf-8")
    print(f"已写入 {cfg_path}")


def patch_manifest() -> None:
    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"未找到 {MANIFEST_PATH}")
    xml = MANIFEST_PATH.read_text(encoding="utf-8")

    if "android.software.leanback" not in xml:
        uses_features = (
            '\n    <uses-feature android:name="android.software.leanback" android:required="false" />\n'
            '    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />\n'
        )
        xml = re.sub(r"(<application\b)", uses_features + r"    \1", xml, count=1)
        print("已注入 leanback / touchscreen 非强制特性声明")

    dlna_perms = [
        "android.permission.ACCESS_WIFI_STATE",
        "android.permission.CHANGE_WIFI_MULTICAST_STATE",
        "android.permission.WAKE_LOCK",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.REQUEST_INSTALL_PACKAGES",
    ]
    missing_perms = [p for p in dlna_perms if p not in xml]
    if missing_perms:
        perm_block = "\n" + "\n".join(f'    <uses-permission android:name="{p}" />' for p in missing_perms) + "\n"
        xml = re.sub(r"(<application\b)", perm_block + r"    \1", xml, count=1)
        print(f"已注入 {len(missing_perms)} 项 DLNA/前台保活权限")

    if "android:usesCleartextTraffic" not in xml:
        xml = re.sub(
            r"<application\b",
            '<application android:usesCleartextTraffic="true"',
            xml,
            count=1,
        )
        print("已注入 android:usesCleartextTraffic=true")

    if "android:networkSecurityConfig" not in xml:
        xml = re.sub(
            r"<application\b",
            '<application android:networkSecurityConfig="@xml/network_security_config"',
            xml,
            count=1,
        )
        print("已注入 android:networkSecurityConfig")

    tv_banner_exists = (ROOT / "src-tauri" / "icons" / "android" / "drawable-xhdpi" / "tv_banner.png").exists()
    banner_ref = "@drawable/tv_banner" if tv_banner_exists else "@mipmap/ic_launcher"
    if "android:hardwareAccelerated=" not in xml:
        xml = re.sub(
            r"<application\b",
            '<application android:hardwareAccelerated="true"',
            xml,
            count=1,
        )
        print("已注入 android:hardwareAccelerated=true")

    if "android:banner=" not in xml:
        xml = re.sub(
            r"<application\b",
            f'<application android:banner="{banner_ref}"',
            xml,
            count=1,
        )
        print(f"已注入 android:banner={banner_ref}")
    elif tv_banner_exists and 'android:banner="@mipmap/ic_launcher"' in xml:
        xml = xml.replace('android:banner="@mipmap/ic_launcher"', 'android:banner="@drawable/tv_banner"', 1)
        print("已将 android:banner 更新为 @drawable/tv_banner")

    if "android.intent.category.LEANBACK_LAUNCHER" not in xml:
        def _add_leanback_category(match: re.Match[str]) -> str:
            block = match.group(0)
            if "android.intent.action.MAIN" in block and "LEANBACK_LAUNCHER" not in block:
                return block.replace(
                    "</intent-filter>",
                    '                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />\n            </intent-filter>',
                    1,
                )
            return block

        xml_new = re.sub(r"<intent-filter\b.*?</intent-filter>", _add_leanback_category, xml, flags=re.DOTALL)
        if xml_new != xml:
            xml = xml_new
            print("已为 MainActivity 注入 LEANBACK_LAUNCHER 分类")

    if "NativePlayerActivity" not in xml:
        activity_xml = (
            '\n        <activity\n'
            '            android:name=".NativePlayerActivity"\n'
            '            android:exported="false"\n'
            '            android:resizeableActivity="true"\n'
            '            android:supportsPictureInPicture="true"\n'
            '            android:configChanges="orientation|screenSize|keyboardHidden|smallestScreenSize|screenLayout|uiMode"\n'
            '            android:theme="@style/Theme.AppCompat.NoActionBar" />\n'
        )
        xml = xml.replace("</application>", activity_xml + "    </application>", 1)
        print("已注册 NativePlayerActivity")

    # 确保 MainActivity 声明完整的 configChanges，防止横竖屏切换或返回时 Activity 重建闪回竖屏
    def _ensure_main_activity_config_changes(match: re.Match[str]) -> str:
        tag = match.group(0)
        needed = ["orientation", "screenSize", "smallestScreenSize", "screenLayout", "keyboardHidden"]
        cfg_m = re.search(r'android:configChanges="([^"]*)"', tag)
        if cfg_m:
            cur_parts = [p.strip() for p in cfg_m.group(1).split("|") if p.strip()]
            for item in needed:
                if item not in cur_parts:
                    cur_parts.append(item)
            new_val = "|".join(cur_parts)
            return tag[:cfg_m.start(1)] + new_val + tag[cfg_m.end(1):]
        insert_attr = f'android:configChanges="{"|".join(needed)}" '
        return tag.replace("<activity ", "<activity " + insert_attr, 1)

    xml_main = re.sub(
        r'<activity\b[^>]*android:name="\.MainActivity"[^>]*>',
        _ensure_main_activity_config_changes,
        xml,
        count=1,
    )
    if xml_main != xml:
        xml = xml_main
        print("已加固 MainActivity configChanges")

    if "updateprovider" not in xml:
        provider_xml = (
            '\n        <provider\n'
            '            android:name="androidx.core.content.FileProvider"\n'
            '            android:authorities="${applicationId}.updateprovider"\n'
            '            android:exported="false"\n'
            '            android:grantUriPermissions="true">\n'
            '            <meta-data\n'
            '                android:name="android.support.FILE_PROVIDER_PATHS"\n'
            '                android:resource="@xml/update_file_paths" />\n'
            '        </provider>\n'
        )
        xml = xml.replace("</application>", provider_xml + "    </application>", 1)
        print("已注册 APK 更新 FileProvider")

    if "DlnaCastService" not in xml:
        service_xml = (
            '\n        <service\n'
            '            android:name=".DlnaCastService"\n'
            '            android:exported="false"\n'
            '            android:foregroundServiceType="mediaPlayback" />\n'
        )
        xml = xml.replace("</application>", service_xml + "    </application>", 1)
        print("已注册 DlnaCastService")

    MANIFEST_PATH.write_text(xml, encoding="utf-8")


def patch_gradle() -> None:
    kts = APP_DIR / "build.gradle.kts"
    groovy = APP_DIR / "build.gradle"
    target = kts if kts.exists() else groovy
    if not target.exists():
        raise FileNotFoundError(f"未找到 app/build.gradle(.kts)")

    content = target.read_text(encoding="utf-8")
    if "androidx.media3:media3-exoplayer" in content:
        print("Media3 依赖已存在，跳过重复注入")
        return

    if target.suffix == ".kts":
        deps = (
            f'\n    implementation("androidx.media3:media3-exoplayer:{MEDIA3_VERSION}")\n'
            f'    implementation("androidx.media3:media3-ui:{MEDIA3_VERSION}")\n'
            f'    implementation("androidx.media3:media3-common:{MEDIA3_VERSION}")\n'
        )
    else:
        deps = (
            f"\n    implementation 'androidx.media3:media3-exoplayer:{MEDIA3_VERSION}'\n"
            f"    implementation 'androidx.media3:media3-ui:{MEDIA3_VERSION}'\n"
            f"    implementation 'androidx.media3:media3-common:{MEDIA3_VERSION}'\n"
        )

    m = re.search(r"dependencies\s*\{", content)
    if not m:
        raise ValueError(f"在 {target} 中未找到 dependencies 块")
    insert_pos = m.end()
    content = content[:insert_pos] + deps + content[insert_pos:]
    target.write_text(content, encoding="utf-8")
    print(f"已向 {target.name} 注入 Media3 {MEDIA3_VERSION} 依赖")


def write_kotlin_sources() -> None:
    main_path, pkg = find_main_activity()
    native_path = main_path.parent / "NativePlayerActivity.kt"
    dlna_svc_path = main_path.parent / "DlnaCastService.kt"
    native_path.write_text(
        NATIVE_PLAYER_ACTIVITY_TEMPLATE.replace("__PACKAGE__", pkg),
        encoding="utf-8",
    )
    dlna_svc_path.write_text(
        DLNA_CAST_SERVICE_TEMPLATE.replace("__PACKAGE__", pkg),
        encoding="utf-8",
    )
    main_path.write_text(
        MAIN_ACTIVITY_TEMPLATE.replace("__PACKAGE__", pkg),
        encoding="utf-8",
    )
    print(f"已写入 {native_path.name}、{dlna_svc_path.name} 与更新 {main_path.name}（package={pkg}）")


def sync_android_icons() -> None:
    import shutil
    src_root = ROOT / "src-tauri" / "icons" / "android"
    dst_root = APP_DIR / "src" / "main" / "res"
    if not src_root.exists():
        print(f"跳过 Android 图标同步：未找到 {src_root}")
        return
    copied = 0
    for src_file in src_root.rglob("*"):
        if not src_file.is_file():
            continue
        rel = src_file.relative_to(src_root)
        dst_file = dst_root / rel
        dst_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_file, dst_file)
        copied += 1
    print(f"已同步 {copied} 个 Android 图标/Banner/自适应资源到 {dst_root}")


def patch_strings_xml() -> None:
    values_dir = APP_DIR / "src" / "main" / "res" / "values"
    values_dir.mkdir(parents=True, exist_ok=True)
    strings_path = values_dir / "strings.xml"
    app_label = "红果极速版"
    if strings_path.exists():
        text = strings_path.read_text(encoding="utf-8")
        if 'name="app_name"' in text:
            text = re.sub(
                r'(<string\s+name="app_name"[^>]*>)[\s\S]*?(</string>)',
                rf'\g<1>{app_label}\g<2>',
                text,
            )
        else:
            text = text.replace("</resources>", f'    <string name="app_name">{app_label}</string>\n</resources>', 1)
        if 'name="main_activity_title"' in text:
            text = re.sub(
                r'(<string\s+name="main_activity_title"[^>]*>)[\s\S]*?(</string>)',
                rf'\g<1>{app_label}\g<2>',
                text,
            )
        else:
            text = text.replace("</resources>", f'    <string name="main_activity_title">{app_label}</string>\n</resources>', 1)
        strings_path.write_text(text, encoding="utf-8")
    else:
        strings_path.write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<resources>\n'
            f'    <string name="app_name">{app_label}</string>\n'
            f'    <string name="main_activity_title">{app_label}</string>\n'
            '</resources>\n',
            encoding="utf-8",
        )
    print(f"已统一 Android 应用显示名称为：{app_label}（{strings_path}）")


def main() -> int:
    if not ANDROID_DIR.exists():
        print(f"错误：未找到 Android 工程目录 {ANDROID_DIR}", file=sys.stderr)
        return 1
    sync_android_icons()
    patch_strings_xml()
    write_network_security_config()
    write_update_file_paths()
    patch_manifest()
    patch_gradle()
    write_kotlin_sources()
    print("Android Media3 / ExoPlayer 原生播放层注入完成")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

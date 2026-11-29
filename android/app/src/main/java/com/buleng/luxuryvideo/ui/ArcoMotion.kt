package com.buleng.luxuryvideo.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.buleng.luxuryvideo.ui.theme.LocalMotionEnabled

@Composable
private fun rememberArcoReveal(key: Any?, durationMillis: Int): Animatable<Float, AnimationVector1D> {
    val motion = LocalMotionEnabled.current
    val progress = remember(key) { Animatable(if (motion) 0f else 1f) }
    LaunchedEffect(key, motion) {
        if (motion) progress.animateTo(1f, tween(durationMillis, easing = FastOutSlowInEasing))
        else progress.snapTo(1f)
    }
    return progress
}

@Composable
fun Modifier.arcoPageMotion(key: Any?, direction: Int = 1): Modifier {
    val motion = LocalMotionEnabled.current
    val progress = rememberArcoReveal(key, 200)
    val distance = with(LocalDensity.current) { 12.dp.toPx() } * direction.coerceIn(-1, 1)
    return if (!motion) this else graphicsLayer {
        val fraction = progress.value
        alpha = .82f + .18f * fraction
        translationX = distance * (1f - fraction)
    }
}

@Composable
fun Modifier.arcoDialogMotion(): Modifier {
    val motion = LocalMotionEnabled.current
    val progress = rememberArcoReveal(Unit, 160)
    return if (!motion) this else graphicsLayer {
        val fraction = progress.value
        alpha = .72f + .28f * fraction
        scaleX = .97f + .03f * fraction
        scaleY = scaleX
    }
}

@Composable
fun Modifier.arcoPressMotion(
    interactionSource: MutableInteractionSource,
    enabled: Boolean = true,
    pressedScale: Float = .97f,
): Modifier {
    if (!LocalMotionEnabled.current || !enabled) return this
    val pressed by interactionSource.collectIsPressedAsState()
    val scale = animateFloatAsState(
        if (pressed) pressedScale.coerceIn(.9f, 1f) else 1f,
        tween(if (pressed) 80 else 140, easing = FastOutSlowInEasing),
        label = "press feedback",
    )
    return graphicsLayer {
        scaleX = scale.value
        scaleY = scale.value
    }
}

@Composable
fun Modifier.arcoFadeIn(key: Any?, enabled: Boolean = true): Modifier {
    val motion = LocalMotionEnabled.current && enabled
    var shown by rememberSaveable(key) { mutableStateOf(!motion) }
    val opacity = remember(key) { Animatable(if (shown || !motion) 1f else 0f) }
    LaunchedEffect(key, motion) {
        if (!motion) {
            shown = true
            opacity.snapTo(1f)
        } else if (!shown) {
            shown = true
            opacity.animateTo(1f, tween(160, easing = FastOutSlowInEasing))
        }
    }
    return if (!motion) this else graphicsLayer { alpha = opacity.value }
}

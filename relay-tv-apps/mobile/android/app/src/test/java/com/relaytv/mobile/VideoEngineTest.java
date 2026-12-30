package com.relaytv.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class VideoEngineTest {
    private static final float WIDE = 16f / 9f;

    @Test
    public void containShowsTheWholePicture() {
        assertArrayEquals(new int[] { 1600, 900 }, VideoStage.fit(1600, 1200, WIDE, "contain", 1));
        assertArrayEquals(new int[] { 1600, 900 }, VideoStage.fit(2400, 900, WIDE, "contain", 1));
    }

    @Test
    public void coverLeavesNoBarsAndFillStretches() {
        assertArrayEquals(new int[] { 2133, 1200 }, VideoStage.fit(1600, 1200, WIDE, "cover", 1));
        assertArrayEquals(new int[] { 1600, 1200 }, VideoStage.fit(1600, 1200, WIDE, "fill", 1));
    }

    @Test
    public void zoomEnlargesAndAnUnknownShapeFillsTheBox() {
        assertArrayEquals(new int[] { 2000, 1125 }, VideoStage.fit(1600, 1200, WIDE, "contain", 1.25));
        assertArrayEquals(new int[] { 1600, 1200 }, VideoStage.fit(1600, 1200, 0, "contain", 1));
    }

    @Test
    public void onlyPassingRefusalsAreWaitedFor() {
        for (int status : new int[] { 406, 429, 503 }) assertTrue(PatientDataSource.isBusy(status));
        for (int status : new int[] { 401, 404, 410, 500 }) assertFalse(PatientDataSource.isBusy(status));
        assertEquals(12, PatientDataSource.triesFor(406));
        assertEquals("a refused account is told soon", 3, PatientDataSource.triesFor(403));
        assertEquals(1, PatientDataSource.triesFor(404));
    }
}
